// The constructed controls of the metadata rules (the design's §9): each a one-byte edit of a real metadata from the
// vector store, or of an item laid out as that metadata lays it out, labelled constructed, which the rule it names
// refuses. Each control is shown beside the unedited metadata, which the same read takes.
import { describe, expect, it } from "vitest";
import { compact as compactBytes, layoutOf, parseMetadata, preambleOf, type Layout } from "../src/internal/polkadot-metadata.js";
import { polkadotStatus } from "../src/polkadot.js";
import { ASSET, blockHash, call, compact, ev, hex, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Ledger } from "./polkadot-ledger.js";
import { metadataOf, runtimeAnswer, type StoreName } from "./polkadot-metadata-store.js";

const WESTEND = "polkadot:67f9723393ef76214df0118c34bbbd3d" as const;
const Q = { act: "payment", finality: "finalized", after: 99n } as const;
const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const ZERO = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]));
const ZERO_EVENTS = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchCompleted(), ev.success()];
const UNDECODED = { state: "pending", reason: "search-incomplete", undecoded: [`${blockHash(100n)}-0`], foreign: [] };
const SETTLED = {
  state: "settled",
  transaction: `${blockHash(100n)}-0`,
  position: "100",
  finality: "finalized",
  moved: [{ asset: `assets:${ASSET}`, amount: "0", to: hex(PAYEE), transaction: `${blockHash(100n)}-0`, place: "call 0" }],
  signer: hex(PAYER),
  presented: "no",
  foreign: [],
};
const hexOf = (b: Uint8Array): `0x${string}` => `0x${Buffer.from(b).toString("hex")}`;
const layout = (b: Uint8Array): Layout => {
  const p = parseMetadata(b);
  if (p.body === undefined) throw new Error("no body");
  return layoutOf(p);
};

/** The payer's item `raw` at block 100 on Westend Asset Hub, read by `metadata`, westmint 1026003's or an edit of it. */
async function westend(raw: Uint8Array, events: Ledger extends { blocks: Map<bigint, (infer I)[]> } ? (I extends { events: infer E } ? E : never) : never, metadata?: Uint8Array) {
  const ledger: Ledger = {
    blocks: new Map([[100n, [{ raw, events }]]]),
    finalized: 100n,
    head: 100n,
    nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) },
    network: WESTEND,
    runtime: "westmint-1026003-v16",
    ...(metadata === undefined ? {} : { metadata: hexOf(metadata) }),
  };
  return plain(await polkadotStatus({ ...refOf(PRESENTED), network: WESTEND }, readerOf(ledger), Q));
}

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
  it("G2: a zero-byte cycle under ChargeAssetTxPayment leaves extension version 0 no decoding, and the payer's act is undecoded", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const x = extensionTy("westmint-1026003-v16", "ChargeAssetTxPayment");
    // Its first field, the tip, made ChargeAssetTxPayment itself: a type that holds itself before any byte.
    const tip = registryOffsets(b)[x]!.fields[0]!;
    const self = compactBytes(BigInt(x));
    expect(self.length).toBe(tip.length);
    b.set(self, tip.at);
    expect(layout(b).signed).toBeNull();
    expect(await westend(ZERO, ZERO_EVENTS, b)).toEqual(UNDECODED);
    expect(await westend(ZERO, ZERO_EVENTS)).toEqual(SETTLED);
  });

  it("G3: a u8 sequence in AsPgas of 2^32 - 1 elements, past the bytes, is refused before it is read, and the item undecoded", async () => {
    const l = layout(metadataOf("statemint-2007000-v16"));
    // A general transaction under extension version 1, as the regression test's: AsPgas Some(Claim(64 bytes of 0x77, …)).
    const u32 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24];
    const item = (length: number[]) => {
      const pgas = [0x01, 0x00, ...length, ...new Array(64).fill(0x77), ...u32(1), ...u32(2), 0x00, ...u32(3)];
      const body = [0x45, 0x01, 0x00, ...pgas, 0x00, 0x01, 0x01, 0x00, ...compact(0), 0x00, 0x00, 0x00, 99, 0, 0x00];
      return Uint8Array.from([...compact(body.length), ...body]);
    };
    expect(preambleOf(item(compact(64)), l)?.signer).toBeNull();
    // The length 2^32 - 1, a Compact<u32> in its four-byte mode: one element a byte, more than the item holds.
    expect(preambleOf(item([0x03, 0xff, 0xff, 0xff, 0xff]), l)).toBeNull();
  });
});

describe("constructed controls of the slots and calls (D5, D6, D8)", () => {
  it("D5: ChargeAssetTxPayment renamed is skipped by its type all the same: the payer's act still settles", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const name = [...new TextEncoder().encode("ChargeAssetTxPayment")];
    // The identifier in the extrinsic section, the last place the name is written with its length.
    let at = -1;
    for (let i = find(b, [name.length << 2, ...name]); i >= 0; i = find(b, [name.length << 2, ...name], i + 1)) at = i;
    b[at + 1] = "D".charCodeAt(0);
    expect(layout(b).signed?.extensions.map((e) => e.identifier)).toContain("DhargeAssetTxPayment");
    expect(await westend(ZERO, ZERO_EVENTS, b)).toEqual(SETTLED);
  });

  it("D6: CheckNonce whose type is not a compact leaves the nonce slot absent, and the payer's own item undecoded", async () => {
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
    // The payer's item as the edited metadata lays it out: the era, the nonce as four bytes, a zero tip, no fee asset,
    // the mode, and the call.
    const inner = [0x84, 0x00, ...PAYER, 0x00, ...new Uint8Array(64), 0x01, 0x00, NONCE, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, ...call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()])];
    const raw = Uint8Array.from([...compact(inner.length), ...inner]);
    expect(preambleOf(raw, l)?.nonce).toBeUndefined();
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

  it("D8: Utility's call variant moved off its pallet's index: its calls are not read, and the payer's act paying zero is undecoded", async () => {
    const b = metadataOf("westmint-1026003-v16");
    const callTy = parseMetadata(metadataOf("westmint-1026003-v16")).body!.extrinsic.call;
    const variants = registryOffsets(b)[callTy]!.variants;
    const utility = variants.find((v) => v.name === "Utility")!;
    expect(b[utility.at]).toBe(40);
    // The first index no variant of the runtime's call holds.
    const unused = [...Array(256).keys()].find((i) => !variants.some((v) => b[v.at] === i))!;
    b[utility.at] = unused;
    expect([...layout(b).callIndex.keys()].filter((k) => k.startsWith("utility."))).toEqual([]);
    expect(await westend(ZERO, ZERO_EVENTS, b)).toEqual(UNDECODED);
  });
});

describe("constructed controls of the metadata as the reader serves it (P5, the reader's answers)", () => {
  const UNREADABLE = (reason: string) => ({ state: "unreadable", reason, foreign: [] });
  const ledger: Ledger = { blocks: new Map([[100n, [{ raw: ZERO, events: ZERO_EVENTS }]]]), finalized: 100n, head: 100n, nonce: { finalized: 6n, head: 6n } };

  it("P5: a System.Version whose spec_version is one past the runtime the reader names is unparseable", async () => {
    const b = metadataOf("statemint-2007000-v16");
    const name = [...new TextEncoder().encode("statemint")];
    const spec = [0xd8, 0x9f, 0x1e, 0x00]; // 2,007,000, little-endian
    const at = find(b, [name.length << 2, ...name, name.length << 2, ...name]);
    const specAt = at + 2 * (1 + name.length) + 4;
    expect([...b.subarray(specAt, specAt + 4)]).toEqual(spec);
    expect(runtimeAnswer("statemint-2007000-v16").specVersion).toBe(2_007_000);
    b[specAt] = 0xd9;
    expect(plain(await polkadotStatus(refOf(PRESENTED), readerOf({ ...ledger, metadata: hexOf(b) }), Q))).toEqual(UNREADABLE("unparseable"));
    expect(plain(await polkadotStatus(refOf(PRESENTED), readerOf(ledger), Q))).toEqual(SETTLED);
  });

  it("the reader answering no metadata, rejecting, or answering what is not hex: history-gap, transport, unparseable", async () => {
    for (const [metadata, reason] of [
      [async () => null, "history-gap"],
      [async () => Promise.reject(new Error("unavailable")), "transport"],
      [async () => "0xzz", "unparseable"],
    ] as const) {
      const reader = { ...readerOf(ledger), metadata } as never;
      expect(plain(await polkadotStatus(refOf(PRESENTED), reader, Q)), reason).toEqual(UNREADABLE(reason));
    }
  });
});
