// The constructed controls of the metadata rules (the design's §9): each a one-byte edit of a real metadata from the
// vector store, or of a real item of the vectors' rows, labelled constructed, which the rule it names refuses. Each
// control is shown beside the unedited metadata or item, which the same read takes. The item each read is of is W1, the
// payer's real profile payment under westmint 1026003, in its copy that transfers zero (constructed: W1 with its amount
// edited to zero), and P2, the real general transaction an AsPgas claim authorizes; its record, its events and its
// block's place are constructed.
import { describe, expect, it } from "vitest";
import { compact as compactBytes, layoutOf, parseMetadata, preambleOf, type Layout } from "../src/internal/polkadot-metadata.js";
import { polkadotStatus } from "../src/polkadot.js";
import { blockHash, call, ev, hex, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Ledger } from "./polkadot-ledger.js";
import { metadataOf, runtimeAnswer, type StoreName } from "./polkadot-metadata-store.js";
import { bodyOf, bytesOf, rowOf, W1, WESTEND, withLength } from "./polkadot-rows.js";

const Q = { act: "payment", finality: "finalized", after: 99n } as const;
const ZERO_EVENTS = [ev.itemCompleted(), W1.remarked, ev.itemCompleted(), ev.batchCompleted(), ev.success()];
const UNDECODED = { state: "pending", reason: "search-incomplete", undecoded: [`${blockHash(100n)}-0`], foreign: [] };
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
const westend = async (raw: Uint8Array, events: Events, metadata?: Uint8Array) => plain(await polkadotStatus(W1.ref, readerOf(westendLedger(raw, events, metadata)), Q));

/**
 * The byte offsets of the registry of a metadata's bytes: for each type, each field's type id (where it begins and its
 * length) and each variant's name and index byte. A walk of scale-info's portable registry of its own, apart from the
 * package's parse, to place the edits.
 */
function registryOffsets(b: Uint8Array): { fields: { at: number; length: number }[]; variants: { name: string; at: number }[] }[] {
  let at = 5;
  const compactAt = (): number => {
    const mode = b[at]! & 3;
    const size = [1, 2, 4, 5 + (b[at]! >> 2)][mode]!;
    let v = 0;
    for (let i = size - 1; i >= 0; i--) v = v * 256 + b[at + i]!;
    at += size;
    return mode === 3 ? Math.floor(v / 256) : Math.floor(v / 4);
  };
  const str = (): string => {
    const n = compactAt();
    const s = Buffer.from(b.subarray(at, at + n)).toString("utf8");
    at += n;
    return s;
  };
  const vec = (f: () => void): void => {
    for (let n = compactAt(); n > 0; n--) f();
  };
  const option = (f: () => void): void => {
    if (b[at++] === 1) f();
  };
  const fields = (out: { at: number; length: number }[]): void =>
    vec(() => {
      option(str);
      const start = at;
      compactAt();
      out.push({ at: start, length: at - start });
      option(str);
      vec(str);
    });
  const types: { fields: { at: number; length: number }[]; variants: { name: string; at: number }[] }[] = [];
  vec(() => {
    const t = { fields: [] as { at: number; length: number }[], variants: [] as { name: string; at: number }[] };
    compactAt();
    vec(str);
    vec(() => {
      str();
      option(compactAt);
    });
    const kind = b[at++]!;
    if (kind === 0) fields(t.fields);
    else if (kind === 1) {
      vec(() => {
        const name = str();
        fields([]);
        t.variants.push({ name, at: at++ });
        vec(str);
      });
    } else if (kind === 2 || kind === 6) compactAt();
    else if (kind === 3) {
      at += 4;
      compactAt();
    } else if (kind === 4) vec(compactAt);
    else if (kind === 5) at++;
    else {
      compactAt();
      compactAt();
    }
    vec(str);
    types.push(t);
  });
  return types;
}

const find = (b: Uint8Array, needle: readonly number[], from = 0): number => {
  outer: for (let i = from; i + needle.length <= b.length; i++) {
    for (let j = 0; j < needle.length; j++) if (b[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};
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
    expect(plain(await polkadotStatus(refOf(presented), readerOf(ledger(xt)), Q))).toEqual({ state: "pending", reason: "absence-unproven", search, foreign: [] });
    const undecoded = [`${blockHash(100n)}-0`];
    expect(plain(await polkadotStatus(refOf(presented), readerOf(ledger(edited)), Q))).toEqual({
      state: "pending",
      reason: "search-incomplete",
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
      expect(plain(await polkadotStatus(W1.ref, reader, Q)), reason).toEqual(UNREADABLE(reason));
    }
  });
});
