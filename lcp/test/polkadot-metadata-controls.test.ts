// The constructed controls of the metadata rules (the design's §9): each a one-byte edit of a real metadata from the
// vector store, or of a real item of the vectors' rows, labelled constructed, which the rule it names refuses. Each
// control is shown beside the unedited metadata or item, which the same read takes. The item each read is of is W1, the
// payer's real profile payment under westmint 1026003, in its copy that transfers zero (constructed: W1 with its amount
// edited to zero), and P2, the real general transaction an AsPgas claim authorizes; its record, its events and its
// block's place are constructed.
import { describe, expect, it } from "vitest";
import {
  compact as compactBytes,
  compactAt,
  layoutOf,
  parseMetadata,
  preambleOf,
  shapesFor,
  skip,
  Unparseable,
  type Layout,
  type Shapes,
  type TypeDef,
} from "../src/internal/polkadot-metadata.js";
import { decodeProfileCall, encodeProfileCall, polkadotRecover, polkadotRuntime, polkadotStatus, type PolkadotNetwork } from "../src/polkadot.js";
import { blockHash, call, ev, hex, issuedAt, NONCE, PAYEE, PAYER, plain, readerOf, REMARK, refOf, signed, type HeldRuntime, type Ledger } from "./polkadot-ledger.js";
import { metadataOf, runtimeAnswer, type StoreName } from "./polkadot-metadata-store.js";
import { bodyOf, bytesOf, rowOf, W1, WESTEND, withLength } from "./polkadot-rows.js";
import { afterLastName, find, idAt, registryOffsets, retyped, v14PalletIndexAt } from "./polkadot-metadata-edits.js";

const Q = { act: "payment", finality: "finalized" } as const;
/** W1's reference, with the position at issue its option states: block 99. */
const W1_REF = { ...W1.ref, position: issuedAt(99n) };
const ZERO_EVENTS = [ev.itemCompleted(), W1.remarked, ev.itemCompleted(), ev.batchCompleted(), ev.success()];
const UNDECODED = { state: "pending", reason: "search-incomplete", search: { next: "101", undecoded: [`${blockHash(100n)}-0`] }, rangeLeft: false, undecoded: [`${blockHash(100n)}-0`], foreign: [] };
const SETTLED = {
  state: "settled",
  transaction: `${blockHash(100n)}-0`,
  position: "100",
  finality: "finalized",
  moved: [{ asset: `assets:${W1.row.expect.profileCall!.assetId}`, amount: "0", to: hex(W1.payee), transaction: `${blockHash(100n)}-0`, place: "call 0" }],
  signer: hex(W1.signer),
  presented: "no",
  foreign: [],
};
const hexOf = (b: Uint8Array): `0x${string}` => `0x${Buffer.from(b).toString("hex")}`;
const layout = (b: Uint8Array): Layout => {
  const p = parseMetadata(b);
  if (p.body === undefined) throw new Error("no body");
  return layoutOf(p);
};
type Events = Ledger extends { blocks: Map<bigint, (infer I)[]> } ? (I extends { events: infer E } ? E : never) : never;

/** The ledger of the payer's item `raw` at block 100 on Westend Asset Hub, its nonce consumed, read by westmint 1026003's metadata or `metadata`. */
const westendLedger = (raw: Uint8Array, events: Events, metadata?: Uint8Array): Ledger => ({
  blocks: new Map([[100n, [{ raw, events }]]]),
  finalized: 100n,
  head: 100n,
  nonce: { finalized: BigInt(W1.row.expect.nonce) + 1n, head: BigInt(W1.row.expect.nonce) + 1n },
  network: WESTEND,
  runtime: "westmint-1026003-v16",
  ...(metadata === undefined ? {} : { metadata: hexOf(metadata) }),
});
/** W1's reference read over the payer's item `raw` at block 100, by westmint 1026003's metadata or `metadata`. */
const westend = async (raw: Uint8Array, events: Events, metadata?: Uint8Array) => plain(await polkadotStatus(W1_REF, readerOf(westendLedger(raw, events, metadata)), Q));

const extensionTy = (name: StoreName, identifier: string, version = 0): number => {
  const p = parseMetadata(metadataOf(name));
  return p.body!.extrinsic.byVersion.get(version)!.find((e) => e.identifier === identifier)!.ty;
};

describe("constructed controls of the type graph (G2, G3)", () => {
  it("G2: a zero-byte cycle under ChargeAssetTxPayment leaves extension version 0 no decoding, and W1's act is undecoded", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const x = extensionTy("westmint-1026003-v16", "ChargeAssetTxPayment");
    // Its first field, the tip, made ChargeAssetTxPayment itself: a type that holds itself before any byte.
    const tip = registryOffsets(b)[x]!.fields[0]!;
    const self = compactBytes(BigInt(x));
    expect(self.length).toBe(tip.length);
    b.set(self, tip.at);
    expect(layout(b).signed).toBeNull();
    expect(await westend(W1.zero, ZERO_EVENTS, b)).toEqual(UNDECODED);
    expect(await westend(W1.zero, ZERO_EVENTS)).toEqual(SETTLED);
  });

  it("G3: P2's AsPgas payload, a u8 sequence, given 2^32 - 1 elements past the bytes, is refused before it is read, and P2 is undecoded", async () => {
    const l = layout(metadataOf("statemint-2007000-v16"));
    const p2 = rowOf("P2");
    const xt = bytesOf(p2);
    // After the length prefix, 0x45 and the version 0x01, VerifyMultiSignature's Disabled: AsPgas's Some, the variant
    // Claim, and its payload's length, 785 as a two-byte Compact<u32>.
    expect([...xt.subarray(4, 9)]).toEqual([0x00, 0x01, 0x00, 0x45, 0x0c]);
    // The length 2^32 - 1, a Compact<u32> in its four-byte mode: one element a byte, more than the item holds.
    const body = bodyOf(xt);
    const edited = withLength([...body.subarray(0, 5), 0x03, 0xff, 0xff, 0xff, 0xff, ...body.subarray(7)]);
    expect(preambleOf(xt, l)).toMatchObject({ format: "general", signer: null, call: p2.expect.call.at });
    expect(preambleOf(edited, l)).toBeNull();
    // In a search for another payer's payment: the unedited P2 is passed, the edited one is an item the search could
    // not decode, holding every answer of absence.
    const presented = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
    const ledger = (raw: Uint8Array): Ledger => ({
      blocks: new Map([[100n, [{ raw, events: [ev.success()] }]]]),
      finalized: 110n,
      head: 110n,
      nonce: { finalized: BigInt(NONCE), head: BigInt(NONCE) },
      valid: 50n,
    });
    const search = { next: "111", validated: "50" };
    expect(plain(await polkadotStatus(refOf(presented, 99n), readerOf(ledger(xt)), Q))).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search, foreign: [] });
    const undecoded = [`${blockHash(100n)}-0`];
    expect(plain(await polkadotStatus(refOf(presented, 99n), readerOf(ledger(edited)), Q))).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { ...search, undecoded },
      undecoded,
      foreign: [],
    });
  });
});

describe("constructed controls of the slots and calls (D5, D6, D8)", () => {
  it("D5: ChargeAssetTxPayment renamed is skipped by its type all the same: W1's act still settles", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const name = [...new TextEncoder().encode("ChargeAssetTxPayment")];
    // The identifier in the extrinsic section, the last place the name is written with its length.
    let at = -1;
    for (let i = find(b, [name.length << 2, ...name]); i >= 0; i = find(b, [name.length << 2, ...name], i + 1)) at = i;
    b[at + 1] = "D".charCodeAt(0);
    expect(layout(b).signed?.extensions.map((e) => e.identifier)).toContain("DhargeAssetTxPayment");
    expect(await westend(W1.zero, ZERO_EVENTS, b)).toEqual(SETTLED);
  });

  it("D6: CheckNonce whose type is not a compact leaves the nonce slot absent, and the payer's own item, W1, undecoded", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const nonce = extensionTy("westmint-1026003-v16", "CheckNonce");
    const u32 = parseMetadata(metadataOf("westmint-1026003-v16")).body!.types.findIndex((t) => t.def.k === "primitive" && t.def.p === "u32");
    // CheckNonce's one field, a Compact<u32>, made the registry's u32: a nonce of four fixed bytes, no compact.
    const field = registryOffsets(b)[nonce]!.fields[0]!;
    const to = compactBytes(BigInt(u32));
    expect(to.length).toBe(field.length);
    b.set(to, field.at);
    const l = layout(b);
    expect([layout(metadataOf("westmint-1026003-v16")).signed?.nonce, l.signed?.nonce]).toEqual([6, "absent"]);
    // W1's copy that transfers zero as the edited metadata lays it out: its nonce, the one-byte compact 17 after the
    // era's two bytes, as four bytes, the length prefix recomputed.
    const explicit = Object.values(W1.row.expect.explicit).reduce((n, h) => n + (h.length - 2) / 2, 0);
    const nonceAt = W1.row.expect.call.at - explicit + 2;
    expect(W1.zero[nonceAt]).toBe(Number(W1.row.expect.nonce) << 2);
    const body = bodyOf(W1.zero);
    const raw = withLength([...body.subarray(0, nonceAt - 2), Number(W1.row.expect.nonce), 0x00, 0x00, 0x00, ...body.subarray(nonceAt - 1)]);
    expect(preambleOf(raw, l)).toMatchObject({ format: "signed", nonce: undefined, call: W1.row.expect.call.at + 3 });
    expect(await westend(raw, ZERO_EVENTS, b)).toEqual(UNDECODED);
  });

  it("D6: VerifyMultiSignature listed twice in extension version 1 leaves the signer slot absent", () => {
    const b = metadataOf("statemint-2007000-v16");
    // Version 1's indexes, [13, 14, 0, 15, 16, 17, 1…12]: the third, AuthorizeCall's 0, made 14, VerifyMultiSignature's.
    const at = find(b, [0x01, 0x48, 13 << 2, 14 << 2, 0x00, 15 << 2]);
    expect(at).toBeGreaterThan(0);
    expect(layout(metadataOf("statemint-2007000-v16")).general.get(1)?.verify).toBe(1);
    b[at + 4] = 14 << 2;
    expect(layout(b).general.get(1)?.verify).toBe("absent");
  });

  it("D8: Utility's call variant moved off its pallet's index: its calls are not read, and W1's act paying zero is undecoded", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const callTy = parseMetadata(metadataOf("westmint-1026003-v16")).body!.extrinsic.call;
    const variants = registryOffsets(b)[callTy]!.variants;
    const utility = variants.find((v) => v.name === "Utility")!;
    expect(b[utility.at]).toBe(40);
    // The first index no variant of the runtime's call holds.
    const unused = [...Array(256).keys()].find((i) => !variants.some((v) => b[v.at] === i))!;
    b[utility.at] = unused;
    expect([...layout(b).callIndex.keys()].filter((k) => k.startsWith("utility."))).toEqual([]);
    expect(await westend(W1.zero, ZERO_EVENTS, b)).toEqual(UNDECODED);
  });
});

describe("constructed controls of the metadata as the reader serves it (P5, the reader's answers)", () => {
  const UNREADABLE = (reason: string) => ({ state: "unreadable", reason, foreign: [] });
  const ledger = westendLedger(W1.zero, ZERO_EVENTS);

  it("P5: a System.Version whose spec_version is one past the runtime the reader names is unparseable", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const name = [...new TextEncoder().encode("westmint")];
    const spec = [0xd3, 0xa7, 0x0f, 0x00]; // 1,026,003, little-endian
    const at = find(b, [name.length << 2, ...name, name.length << 2, ...name]);
    const specAt = at + 2 * (1 + name.length) + 4;
    expect([...b.subarray(specAt, specAt + 4)]).toEqual(spec);
    expect(runtimeAnswer("westmint-1026003-v16").specVersion).toBe(1_026_003);
    b[specAt] = 0xd4;
    expect(await westend(W1.zero, ZERO_EVENTS, b)).toEqual(UNREADABLE("unparseable"));
    expect(await westend(W1.zero, ZERO_EVENTS)).toEqual(SETTLED);
  });

  it("the reader answering no metadata, rejecting, or answering what is not hex: history-gap, transport, unparseable", async () => {
    for (const [metadata, reason] of [
      [async () => null, "history-gap"],
      [async () => Promise.reject(new Error("unavailable")), "transport"],
      [async () => "0xzz", "unparseable"],
    ] as const) {
      const reader = { ...readerOf(ledger), metadata } as never;
      expect(plain(await polkadotStatus(W1_REF, reader, Q)), reason).toEqual(UNREADABLE(reason));
    }
  });
});

// The controls of the U1 review's table (its M5): each rule shown by an edit, one byte or one type id, of a real
// metadata from the store or of a real or ledger item, labelled constructed, beside the unedited one, which the same read
// takes; each fails under the one mutation of the rule's code that the review found no control for.

/** A store file's metadata, edited, as a runtime a state holds: its own recorded runtime, under a code hash of its own. */
const held = (name: StoreName, edited: Uint8Array, mark = 0x0e): HeldRuntime => ({
  runtime: { ...runtimeAnswer(name), codeHash: `0x${mark.toString(16).padStart(2, "0").repeat(32)}` },
  metadata: hexOf(edited),
});
/** A reader that serves one store file's runtime, or that runtime with `edited` metadata, for every block and state. */
const runtimeReader = (name: StoreName, network: PolkadotNetwork, edited?: Uint8Array) =>
  readerOf({ blocks: new Map(), finalized: 1n, head: 1n, nonce: { finalized: 0n, head: 0n }, network, runtimes: [[0n, edited === undefined ? name : held(name, edited)]] });
const STATEMINT = "polkadot:68d56f15f85d3136970ec16946040bc1" as const;
const PROFILE = call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]);
/** The payer's item at the signed nonce in block 100, before the position given, named by the hint: the instrument's consumer. */
const consumerLedger = (runtime?: HeldRuntime): Ledger => ({
  blocks: new Map([[100n, [{ raw: signed(PAYER, NONCE, call.remark()), events: [ev.success()] }]]]),
  finalized: 101n,
  head: 101n,
  nonce: { finalized: BigInt(NONCE) + 1n, head: BigInt(NONCE) + 1n },
  ...(runtime === undefined ? {} : { runtimes: [[0n, runtime]] }),
});
const consumerRead = async (runtime?: HeldRuntime) =>
  plain(await polkadotStatus({ ...refOf(signed(PAYER, NONCE, PROFILE), 100n), transaction: `${blockHash(100n)}-0` }, readerOf(consumerLedger(runtime)), { act: "payment", finality: "finalized" }));

describe("D3: the build by the runtime's metadata, its formats", () => {
  it("D3: a store copy with Utility moved, its pallet and its call's variant, builds and decodes the profile's call by the new index", async () => {
    const b = metadataOf("statemint-2007000-v14");
    const callTy = parseMetadata(metadataOf("statemint-2007000-v14")).body!.extrinsic.call;
    const variants = registryOffsets(b)[callTy]!.variants;
    const unused = [...Array(256).keys()].find((i) => !variants.some((v) => b[v.at] === i))!;
    const utility = variants.find((v) => v.name === "Utility")!;
    const pallet = v14PalletIndexAt(b, "Utility");
    expect([b[utility.at], b[pallet]]).toEqual([40, 40]);
    b[utility.at] = unused;
    b[pallet] = unused;
    const moved = await polkadotRuntime(runtimeReader("statemint-2007000-v14", STATEMINT, b), 0n);
    const real = await polkadotRuntime(runtimeReader("statemint-2007000-v14", STATEMINT), 0n);
    if ("refused" in moved || "refused" in real) throw new Error("no runtime");
    const c = { assetId: 1337, dest: PAYEE, amount: 99_999n, remark: REMARK };
    const built = encodeProfileCall(c, moved);
    expect([built[0], built[1]]).toEqual([unused, 2]);
    expect(decodeProfileCall(built, moved)).toMatchObject({ assetId: 1337, amount: 99_999n });
    expect(decodeProfileCall(built, real)).toEqual({ refused: true, code: "polkadot/call-not-profile" });
    expect(encodeProfileCall(c, real)[0]).toBe(40);
  });

  it("D3: a runtime that declares no format 4 decodes no signed v4 item, and one that declares no format 5 no general one", async () => {
    // V16's `versions`, [4, 5], then the address, call and signature type ids: made [5, 5] and [4, 4].
    const formats = (name: StoreName, edit: readonly number[]) => {
      const b = metadataOf(name);
      const { address, call: c, signature } = parseMetadata(metadataOf(name)).body!.extrinsic;
      const at = find(b, [0x08, 4, 5, ...compactBytes(BigInt(address)), ...compactBytes(BigInt(c)), ...compactBytes(BigInt(signature))]);
      expect(at).toBeGreaterThan(0);
      b.set(edit, at + 1);
      return b;
    };
    expect(await westend(W1.zero, ZERO_EVENTS, formats("westmint-1026003-v16", [5, 5]))).toEqual(UNDECODED);
    expect(await westend(W1.zero, ZERO_EVENTS)).toEqual(SETTLED);
    const p4 = bytesOf(rowOf("P4"));
    const l = (b: Uint8Array) => layout(b);
    expect(preambleOf(p4, l(formats("statemint-2005003-v16", [4, 4])))).toBeNull();
    expect(preambleOf(p4, l(metadataOf("statemint-2005003-v16")))).not.toBeNull();
  });
});

describe("D10, D11 and the runtime the build needs", () => {
  it("D10: a presented extrinsic whose nonce byte differs from the one the reference read: unparseable where the lapse needs the reference", async () => {
    const presented = signed(PAYER, NONCE, PROFILE);
    const edited = signed(PAYER, NONCE + 1, PROFILE);
    const ledger: Ledger = { blocks: new Map(), finalized: 110n, head: 110n, nonce: { finalized: BigInt(NONCE), head: BigInt(NONCE) }, valid: 50n };
    const q = { act: "payment", finality: "finalized" } as const;
    expect(plain(await polkadotStatus({ ...refOf(presented, 108n), extrinsic: hexOf(edited) }, readerOf(ledger), q))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(plain(await polkadotStatus(refOf(presented, 108n), readerOf(ledger), q))).toMatchObject({ state: "pending", reason: "absence-unproven" });
  });

  it("D11: a runtime whose BlockHashCount is 16 ends the era 17 blocks after its birth: the lapse, where 4,096 leaves it live", async () => {
    const b = metadataOf("statemint-2007000-v16");
    const name = [..."BlockHashCount"].map((c) => c.charCodeAt(0));
    const at = find(b, [14 << 2, ...name, 14 << 2, 0x10, 0x00, 0x10, 0x00, 0x00]);
    expect(at).toBeGreaterThan(0);
    b[at + 1 + name.length + 2] = 0x10;
    b[at + 1 + name.length + 3] = 0x00;
    // An era of 64 blocks validated at 64, born at 64: finalized 90 is past 64 + 17 and before 64 + 64.
    const ledger = (runtime?: HeldRuntime): Ledger => ({ blocks: new Map(), finalized: 90n, head: 90n, nonce: { finalized: BigInt(NONCE), head: BigInt(NONCE) }, valid: 64n, ...(runtime === undefined ? {} : { runtimes: [[0n, runtime]] }) });
    // The payer's profile payment of era (64, 0), its two bytes 0x05 0x00.
    const presented = withLength([0x84, 0x00, ...PAYER, 0x00, ...new Uint8Array(64), 0x05, 0x00, ...compactBytes(BigInt(NONCE)), 0x00, 0x00, 0x00, ...PROFILE]);
    const ref = { ...refOf(presented, 88n), era: { period: 64, phase: 0 } };
    const q = { act: "payment", finality: "finalized" } as const;
    expect(plain(await polkadotStatus(ref, readerOf(ledger(held("statemint-2007000-v16", b))), q))).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(plain(await polkadotStatus(ref, readerOf(ledger()), q))).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("polkadot/runtime-unsupported: polkadotRuntime of a runtime that names no Utility.batch_all, and recover under one that declares no format 4", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const callTy = parseMetadata(metadataOf("westmint-1026003-v16")).body!.extrinsic.call;
    const variants = registryOffsets(b)[callTy]!.variants;
    b[variants.find((v) => v.name === "Utility")!.at] = [...Array(256).keys()].find((i) => !variants.some((v) => b[v.at] === i))!;
    expect(await polkadotRuntime(runtimeReader("westmint-1026003-v16", WESTEND, b), 0n)).toEqual({ refused: true, code: "polkadot/runtime-unsupported" });
    expect(await polkadotRuntime(runtimeReader("westmint-1026003-v16", WESTEND), 0n)).toMatchObject({ specVersion: 1_026_003 });
    // recover of W1 under westmint 1026003 with V16's `versions` made [5, 5].
    const f = metadataOf("westmint-1026003-v16");
    const { address, call: c, signature } = parseMetadata(metadataOf("westmint-1026003-v16")).body!.extrinsic;
    f.set([5, 5], find(f, [0x08, 4, 5, ...compactBytes(BigInt(address)), ...compactBytes(BigInt(c)), ...compactBytes(BigInt(signature))]) + 1);
    const recover = (runtime: StoreName | HeldRuntime) =>
      polkadotRecover(
        { network: WESTEND, tx: `${blockHash(100n)}-0`, option: {} as never },
        readerOf({ ...westendLedger(W1.xt, [W1.remarked, ev.success()]), runtimes: [[0n, runtime]] }),
      );
    expect(await recover(held("westmint-1026003-v16", f))).toEqual({ refused: true, code: "polkadot/runtime-unsupported" });
    expect(await recover("westmint-1026003-v16")).toBe(W1.ref.h);
  });

  it("the cache key holds the code hash: a state holding the same spec under another code hash, and other metadata, decodes its block by that metadata", async () => {
    // States from block 100 hold westmint 1026003's spec under another code hash, its metadata with Utility's variant
    // moved off its pallet's index: block 100, by the real runtime, holds W1b, which fills the reader's cache; block
    // 101 holds W1's copy paying zero, which the other metadata does not read.
    const b = metadataOf("westmint-1026003-v16");
    const callTy = parseMetadata(metadataOf("westmint-1026003-v16")).body!.extrinsic.call;
    const variants = registryOffsets(b)[callTy]!.variants;
    b[variants.find((v) => v.name === "Utility")!.at] = [...Array(256).keys()].find((i) => !variants.some((v) => b[v.at] === i))!;
    const ledger = (later: StoreName | HeldRuntime): Ledger => ({
      ...westendLedger(W1.zero, ZERO_EVENTS),
      blocks: new Map([
        [100n, [{ raw: bytesOf(rowOf("W1b")), events: [ev.success()] }]],
        [101n, [{ raw: W1.zero, events: ZERO_EVENTS }]],
      ]),
      finalized: 101n,
      head: 101n,
      runtimes: [
        [0n, "westmint-1026003-v16"],
        [100n, later],
      ],
    });
    const T = `${blockHash(101n)}-0`;
    expect(plain(await polkadotStatus(W1_REF, readerOf(ledger(held("westmint-1026003-v16", b))), Q))).toEqual({ ...UNDECODED, search: { next: "102", undecoded: [T] }, undecoded: [T] });
    expect(plain(await polkadotStatus(W1_REF, readerOf(ledger("westmint-1026003-v16")), Q))).toMatchObject({ state: "settled", transaction: T });
  });
});

describe("D6 and D8: the slots and calls by their shapes", () => {
  it("D8: Assets.transfer_keep_alive's amount made Compact<u64>, which skips alike: the call is not read, and W1's act paying zero is undecoded", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const { types, pallets } = parseMetadata(metadataOf("westmint-1026003-v16")).body!;
    const assets = pallets.find((p) => p.name === "Assets")!;
    const amount = registryOffsets(b)[assets.calls!]!.variants.find((v) => v.name === "transfer_keep_alive")!.fields[2]!;
    const u64 = types.findIndex((t) => t.def.k === "compact" && types[t.def.ty]!.def.k === "primitive" && (types[t.def.ty]!.def as { p: string }).p === "u64");
    const edited = retyped(b, amount, u64);
    expect(layout(edited).callIndex.has("assets.transfer_keep_alive")).toBe(false);
    expect(await westend(W1.zero, ZERO_EVENTS, edited)).toEqual(UNDECODED);
  });

  it("D6: CheckMortality typed u16, two bytes as the era's, leaves the era slot absent: the reference unconfirmed, the payer's item at the signed nonce no consumer", async () => {
    const b = metadataOf("statemint-2007000-v16");
    const u16 = parseMetadata(metadataOf("statemint-2007000-v16")).body!.types.findIndex((t) => t.def.k === "primitive" && t.def.p === "u16");
    const edited = retyped(b, idAt(b, afterLastName(b, "CheckMortality")), u16);
    expect(layout(edited).signed?.era).toBe("absent");
    expect(await consumerRead(held("statemint-2007000-v16", edited))).toEqual({ state: "pending", reason: "search-incomplete", search: { next: "102", instrument: `${blockHash(100n)}-0` }, rangeLeft: false, foreign: [] });
    // The control: the item read as the instrument's consumer at the position given, whose before-position the search,
    // proving no absence, answers absence-unproven; one not read as the consumer leaves search-incomplete above.
    expect(await consumerRead()).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false });
  });

  it("D6: VerifyMultiSignature's Disabled made variant 2 leaves the signer slot absent: P4, signed, is undecoded", async () => {
    const b = metadataOf("statemint-2005003-v16");
    const ty = parseMetadata(metadataOf("statemint-2005003-v16")).body!.extrinsic.byVersion.get(1)!.find((e) => e.identifier === "VerifyMultiSignature")!.ty;
    const disabled = registryOffsets(b)[ty]!.variants.find((v) => v.name === "Disabled")!;
    expect(b[disabled.at]).toBe(0);
    b[disabled.at] = 2;
    const p4 = bytesOf(rowOf("P4"));
    expect(layout(b).general.get(1)?.verify).toBe("absent");
    expect(preambleOf(p4, layout(b))).toMatchObject({ signer: undefined });
    expect(preambleOf(p4, layout(metadataOf("statemint-2005003-v16")))?.signer).toBeInstanceOf(Uint8Array);
  });

  it("D6: a v4 item signed through MultiAddress::Address32, the payer's account, at the signed nonce, names no signer: no consumer, no failed", async () => {
    const body = [0x84, 0x03, ...PAYER, 0x00, ...new Uint8Array(64), 0x01, 0x00, ...compactBytes(BigInt(NONCE)), 0x00, 0x00, 0x00, ...PROFILE];
    const address32 = withLength(body);
    const ledger: Ledger = { ...consumerLedger(), blocks: new Map([[100n, [{ raw: address32, events: [ev.success()] }]]]) };
    const q = { act: "payment", finality: "finalized" } as const;
    expect(plain(await polkadotStatus({ ...refOf(signed(PAYER, NONCE, PROFILE), 100n), transaction: `${blockHash(100n)}-0` }, readerOf(ledger), q))).toEqual({ state: "pending", reason: "search-incomplete", search: { next: "102" }, rangeLeft: false, foreign: [] });
  });

  it("D6: MultiAddress::Id holding [u64; 4], 32 bytes that are no account: the signer slot absent, and W1 undecoded", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const { types, extrinsic } = parseMetadata(metadataOf("westmint-1026003-v16")).body!;
    const id = registryOffsets(b)[extrinsic.address]!.variants.find((v) => v.name === "Id")!.fields[0]!;
    const words = types.findIndex((t) => t.def.k === "array" && t.def.len === 4 && types[t.def.ty]!.def.k === "primitive" && (types[t.def.ty]!.def as { p: string }).p === "u64");
    const edited = retyped(b, id, words);
    expect(layout(edited).signed?.signer).toBe("absent");
    expect(await westend(W1.zero, ZERO_EVENTS, edited)).toEqual(UNDECODED);
  });
});

describe("the SCALE rules of the skipper, by the real items and constructed registries", () => {
  it("each value the rules refuse, beside the unedited one", () => {
    const w = layout(metadataOf("westmint-1026003-v16"));
    const s = layout(metadataOf("statemint-2007000-v16"));
    const explicitAt = W1.row.expect.call.at - Object.values(W1.row.expect.explicit).reduce((n, h) => n + (h.length - 2) / 2, 0);
    // W1's explicit bytes: era e503, nonce 0x44 (17), tip 0x00, no asset 0x00, mode 0x00.
    expect([...W1.xt.subarray(explicitAt, explicitAt + 6)]).toEqual([0xe5, 0x03, 0x44, 0x00, 0x00, 0x00]);
    const edit = (at: number, bytes: readonly number[], drop = 1) => withLength([...bodyOf(W1.xt).subarray(0, at - 2), ...bytes, ...bodyOf(W1.xt).subarray(at - 2 + drop)]);
    expect(preambleOf(W1.xt, w)).not.toBeNull();
    // A variant index the type does not list: the metadata-hash mode 2.
    expect(preambleOf(edit(explicitAt + 5, [0x02]), w)).toBeNull();
    // A compact not in its shortest form: the nonce 17 in two bytes.
    expect(preambleOf(edit(explicitAt + 2, [0x45, 0x00]), w)).toBeNull();
    // An era whose period is below 4: e = 0x0010, period 2.
    expect(preambleOf(edit(explicitAt, [0x10, 0x00], 2), w)?.era).toBeUndefined();
    expect(preambleOf(W1.xt, w)?.era).toEqual({ period: 64, phase: 62 });
    // A bool that is neither 0 nor 1: P2's RestrictOrigins, true, made 2. Its explicit bytes begin after the two-byte
    // length prefix, 0x45 and the extension version.
    const p2 = bytesOf(rowOf("P2"));
    let restrict = 4;
    for (const [id, h] of Object.entries(rowOf("P2").expect.explicit)) {
      if (id === "RestrictOrigins") break;
      restrict += (h.length - 2) / 2;
    }
    expect(p2[restrict]).toBe(1);
    expect(preambleOf(p2, s)).not.toBeNull();
    const bad = p2.slice();
    bad[restrict] = 2;
    expect(preambleOf(bad, s)).toBeNull();
    // A compact of a u8 past 255: 300 in its two-byte mode.
    expect([compactAt(Uint8Array.of(0xb1, 0x04), 0, 1), compactAt(Uint8Array.of(0xb1, 0x04), 0, 2)?.value]).toEqual([null, 300n]);
    // A char that is no Unicode scalar value, a str that is no UTF-8, a bit sequence of u32 store units.
    const one = (def: TypeDef) => shapesFor([{ params: new Map(), def }, { params: new Map(), def: { k: "primitive", p: "u32" } }], [0])!;
    const char = one({ k: "primitive", p: "char" });
    expect([skip(Uint8Array.of(0x41, 0, 0, 0), 0, 0, char), skip(Uint8Array.of(0x00, 0xd8, 0, 0), 0, 0, char)]).toEqual([4, null]);
    const str = one({ k: "primitive", p: "str" });
    expect([skip(Uint8Array.of(0x04, 0x41), 0, 0, str), skip(Uint8Array.of(0x04, 0xff), 0, 0, str)]).toEqual([2, null]);
    const bits = one({ k: "bits", store: 1, order: 1 });
    // 9 bits in u32 store units: one unit, 4 bytes, after the one-byte count; 2 bytes do not hold it.
    expect([skip(Uint8Array.of(9 << 2, 0, 0, 0, 0), 0, 0, bits), skip(Uint8Array.of(9 << 2, 0, 0), 0, 0, bits)]).toEqual([5, null]);
  });
});

describe("P2, P3, G1 and G3: the parse's and the skipper's guards", () => {
  it("P3: a type id past the registry, and two variants of one type with one index, are unparseable; P2: a length past the bytes is refused before it is read", () => {
    const b = metadataOf("statemint-1002004-v14");
    const t = registryOffsets(b);
    const count = parseMetadata(metadataOf("statemint-1002004-v14")).body!.types.length;
    // The first field's type id that is written in as many bytes as the count: made the count.
    const field = t.flatMap((x) => x.fields).find((f) => f.length === compactBytes(BigInt(count)).length)!;
    expect(() => parseMetadata(retyped(b, field, count))).toThrow(new Unparseable("a type id past the registry"));
    // A variant's index made its neighbour's.
    const two = t.find((x) => x.variants.length >= 2)!;
    const twin = metadataOf("statemint-1002004-v14");
    twin[two.variants[1]!.at] = twin[two.variants[0]!.at]!;
    expect(() => parseMetadata(twin)).toThrow(new Unparseable("two variants with one index"));
    // The registry's count made 2^30 − 1, a four-byte Compact<u32>, past every byte that follows.
    const long = Uint8Array.from([...b.subarray(0, 5), ...compactBytes(2n ** 30n - 1n), ...b.subarray(5 + compactBytes(BigInt(count)).length)]);
    expect(() => parseMetadata(long)).toThrow(new Unparseable("a length past the bytes"));
    expect(parseMetadata(b).version).toBe(14);
  });

  it("G1: a compact over a bool, CheckNonce's Compact<u32> made Compact<bool>, leaves the version and the call type no decoding: W1 undecoded", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const { types } = parseMetadata(metadataOf("westmint-1026003-v16")).body!;
    const nonce = types[extensionTy("westmint-1026003-v16", "CheckNonce")]!.def;
    if (nonce.k !== "composite") throw new Error("CheckNonce no composite");
    const inner = registryOffsets(b)[nonce.fields[0]!.ty]!.inner!;
    const bool = types.findIndex((x) => x.def.k === "primitive" && x.def.p === "bool");
    const edited = retyped(b, inner, bool);
    expect([layout(edited).signed, layout(edited).call]).toEqual([null, null]);
    expect(await westend(W1.zero, ZERO_EVENTS, edited)).toEqual(UNDECODED);
  });

  it("G3: a u8 sequence of 2^32 − 1 elements and a Vec<()> of as many are each skipped in a counted handful of lookups", () => {
    // P2's AsPgas payload, a u8 sequence: the G3 control above, its lookups counted.
    const s = layout(metadataOf("statemint-2007000-v16"));
    const body = bodyOf(bytesOf(rowOf("P2")));
    const edited = withLength([...body.subarray(0, 5), 0x03, 0xff, 0xff, 0xff, 0xff, ...body.subarray(7)]);
    const aspgas = s.general.get(1)!.extensions.find((e) => e.identifier === "AsPgas")!.ty;
    const counted = (shapes: Shapes, budget: number): Shapes => {
      let n = 0;
      const map = new Map(shapes);
      const get = map.get.bind(map);
      map.get = (k: number) => {
        if (++n > budget) throw new Error(`over ${budget} lookups`);
        return get(k);
      };
      return map;
    };
    expect(skip(edited, 4 + 1, aspgas, counted(s.shapes, 16))).toBeNull();
    // A Vec<()> of 2^32 − 1 elements: its length alone, the elements taking no byte.
    const units = shapesFor([{ params: new Map(), def: { k: "sequence", ty: 1 } }, { params: new Map(), def: { k: "tuple", tys: [] } }], [0])!;
    expect(skip(Uint8Array.of(0x03, 0xff, 0xff, 0xff, 0xff), 0, 0, counted(units, 16))).toBe(5);
  });
});

describe("D7: the call skipped to the depth the runtime decodes an extrinsic", () => {
  it("a call nested 256 batches deep decodes whole; one nested 257 deep, which no runtime decodes (MAX_EXTRINSIC_DEPTH), does not", () => {
    const s = layout(metadataOf("statemint-2007000-v16"));
    const nested = (depth: number): number[] => (depth === 0 ? call.remark() : call.batch([nested(depth - 1)]));
    expect(preambleOf(signed(PAYER, NONCE, nested(256)), s)).not.toBeNull();
    expect(preambleOf(signed(PAYER, NONCE, nested(257)), s)).toBeNull();
  });
});
