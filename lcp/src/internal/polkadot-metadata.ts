/**
 * A runtime's metadata, as lcp reads it to decode the extrinsics that runtime executed: the SCALE
 * `RuntimeMetadataPrefixed` of frame-metadata v23.0.1 (`frame-metadata/src/lib.rs:83-170`), at versions 14, 15 and 16
 * (`v14.rs`, `v15.rs`, `v16.rs`), over scale-info 2.11.6's portable registry (`src/portable.rs`, `src/ty/`), parsed
 * once and kept as the layout below; and the generic SCALE decoder that skips every explicit type before an
 * extrinsic's call by that layout.
 *
 * Every length is checked against the bytes that remain before it is used, and nothing here recurses on input: the
 * parse is linear in the bytes, the type graph walked with an explicit stack, so no metadata, however made, can
 * exhaust the stack or the time a call takes beyond its size.
 *
 * @module
 */

/** The metadata is not metadata of the version it declares (rules P1 to P4), or its `System.Version` disagrees (P5). */
export class Unparseable extends Error {}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAGIC = [0x6d, 0x65, 0x74, 0x61];

// ── the portable registry ────────────────────────────────────────────────────────────────────────────────────────────

/** A scale-info primitive, by its `TypeDefPrimitive` index (scale-info 2.11.6, `src/ty/mod.rs:350-399`). */
const PRIMITIVES = ["bool", "char", "str", "u8", "u16", "u32", "u64", "u128", "u256", "i8", "i16", "i32", "i64", "i128", "i256"] as const;
type Primitive = (typeof PRIMITIVES)[number];
/** The bytes of a fixed-width primitive; `str` has none, being a length and its bytes. */
const WIDTH: Readonly<Record<Primitive, number>> = {
  bool: 1,
  char: 4,
  str: 0,
  u8: 1,
  u16: 2,
  u32: 4,
  u64: 8,
  u128: 16,
  u256: 32,
  i8: 1,
  i16: 2,
  i32: 4,
  i64: 8,
  i128: 16,
  i256: 32,
};

export interface Field {
  readonly name: string | undefined;
  readonly ty: number;
}
export interface Variant {
  readonly name: string;
  readonly index: number;
  readonly fields: readonly Field[];
}
/** A `TypeDef` (scale-info 2.11.6, `src/ty/mod.rs:275-299`), its type ids those of the registry. */
export type TypeDef =
  | { readonly k: "composite"; readonly fields: readonly Field[] }
  | { readonly k: "variant"; readonly variants: readonly Variant[] }
  | { readonly k: "sequence"; readonly ty: number }
  | { readonly k: "array"; readonly len: number; readonly ty: number }
  | { readonly k: "tuple"; readonly tys: readonly number[] }
  | { readonly k: "primitive"; readonly p: Primitive }
  | { readonly k: "compact"; readonly ty: number }
  | { readonly k: "bits"; readonly store: number; readonly order: number };

interface RegistryType {
  readonly params: ReadonlyMap<string, number | undefined>;
  readonly def: TypeDef;
}

// ── parsing (rules P1 to P4) ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * A cursor over the metadata's bytes. Every read checks the bytes that remain and throws `Unparseable` where they do not
 * hold it; a `Vec` or `String` length must fit in them, every element of the schema's sequences taking at least one
 * byte, so that the parse is linear in the bytes (P2). Every type id read is recorded, to be checked against the
 * registry's count (P3).
 */
class Cursor {
  at = 0;
  maxId = -1;
  constructor(readonly b: Uint8Array) {}
  get left(): number {
    return this.b.length - this.at;
  }
  u8(): number {
    const v = this.b[this.at];
    if (v === undefined) throw new Unparseable("the bytes end");
    this.at++;
    return v;
  }
  u32(): number {
    if (this.left < 4) throw new Unparseable("the bytes end");
    const b = this.b;
    const v = (b[this.at]! | (b[this.at + 1]! << 8) | (b[this.at + 2]! << 16)) + b[this.at + 3]! * 2 ** 24;
    this.at += 4;
    return v;
  }
  bytes(n: number): Uint8Array {
    if (n > this.left) throw new Unparseable("the bytes end");
    const out = this.b.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  /** A canonical `Compact<u32>`. */
  compact(): number {
    const first = this.b[this.at];
    const size = first === undefined ? 1 : [1, 2, 4, 5 + (first >> 2)][first & 3]!;
    if (size > this.left) throw new Unparseable("the bytes end");
    const c = compactAt(this.b, this.at, 4);
    if (c === null) throw new Unparseable("not a canonical Compact<u32>");
    this.at = c.next;
    return Number(c.value);
  }
  /** A `Vec`'s length, which must fit in the bytes that remain, each element taking at least one byte. */
  count(): number {
    const n = this.compact();
    if (n > this.left) throw new Unparseable("a length past the bytes");
    return n;
  }
  str(): string {
    const bytes = this.bytes(this.count());
    try {
      return UTF8.decode(bytes);
    } catch {
      throw new Unparseable("a string that is not UTF-8");
    }
  }
  /** `Option<T>`: 0, or 1 and the value. */
  option<T>(read: () => T): T | undefined {
    const tag = this.u8();
    if (tag === 0) return undefined;
    if (tag !== 1) throw new Unparseable("an Option that is neither None nor Some");
    return read();
  }
  vec<T>(read: () => T): T[] {
    const n = this.count();
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read());
    return out;
  }
  /** A type id: scale-info's `UntrackedSymbol`, a `Compact<u32>` (`src/interner.rs:46`). */
  ty(): number {
    const id = this.compact();
    if (id > this.maxId) this.maxId = id;
    return id;
  }
  strings(): void {
    this.vec(() => this.str());
  }
}

/** The portable registry: each `PortableType`'s id is its position (scale-info 2.11.6, `src/portable.rs:58-62`, `:222-226`). */
function registryOf(c: Cursor): RegistryType[] {
  const n = c.count();
  const types: RegistryType[] = [];
  for (let i = 0; i < n; i++) {
    if (c.compact() !== i) throw new Unparseable("a type id that is not its position");
    c.strings(); // path
    const params = new Map<string, number | undefined>();
    for (const p of c.vec(() => ({ name: c.str(), ty: c.option(() => c.ty()) }))) params.set(p.name, p.ty);
    const def = typeDefOf(c);
    c.strings(); // docs
    types.push({ params, def });
  }
  return types;
}

function fieldsOf(c: Cursor): Field[] {
  return c.vec(() => {
    const name = c.option(() => c.str());
    const ty = c.ty();
    c.option(() => c.str()); // type_name
    c.strings(); // docs
    return { name, ty };
  });
}

function typeDefOf(c: Cursor): TypeDef {
  const kind = c.u8();
  switch (kind) {
    case 0:
      return { k: "composite", fields: fieldsOf(c) };
    case 1: {
      const variants = c.vec(() => {
        const name = c.str();
        const fields = fieldsOf(c);
        const index = c.u8();
        c.strings(); // docs
        return { name, index, fields };
      });
      if (new Set(variants.map((v) => v.index)).size !== variants.length) throw new Unparseable("two variants with one index");
      return { k: "variant", variants };
    }
    case 2:
      return { k: "sequence", ty: c.ty() };
    case 3: {
      const len = c.u32();
      return { k: "array", len, ty: c.ty() };
    }
    case 4:
      return { k: "tuple", tys: c.vec(() => c.ty()) };
    case 5: {
      const p = PRIMITIVES[c.u8()];
      if (p === undefined) throw new Unparseable("a primitive index past 14");
      return { k: "primitive", p };
    }
    case 6:
      return { k: "compact", ty: c.ty() };
    case 7: {
      const store = c.ty();
      return { k: "bits", store, order: c.ty() };
    }
    default:
      throw new Unparseable("a TypeDef index past 7");
  }
}

interface Pallet {
  readonly name: string;
  readonly index: number;
  readonly calls: number | undefined;
  readonly constants: ReadonlyMap<string, { ty: number; value: Uint8Array }>;
}

/** V16's `ItemDeprecationInfo`: `NotDeprecated`, `DeprecatedWithoutNote`, or `Deprecated { note, since }`. */
function itemDeprecation(c: Cursor): void {
  const tag = c.u8();
  if (tag === 2) {
    c.str();
    c.option(() => c.str());
  } else if (tag > 2) throw new Unparseable("an ItemDeprecationInfo past 2");
}

/** V16's `EnumDeprecationInfo`, a `BTreeMap<u8, VariantDeprecationInfo>` whose values are 1 or 2 (`v16.rs:615-632`). */
function enumDeprecation(c: Cursor): void {
  let last = -1;
  c.vec(() => {
    const key = c.u8();
    if (key <= last) throw new Unparseable("a map whose keys are not in order");
    last = key;
    const tag = c.u8();
    if (tag === 2) {
      c.str();
      c.option(() => c.str());
    } else if (tag !== 1) throw new Unparseable("a VariantDeprecationInfo that is neither 1 nor 2");
  });
}

/** `StorageEntryMetadata`: V14's and V15's, and V16's with its deprecation. */
function storageEntry(c: Cursor, v: number): void {
  c.str();
  if (c.u8() > 1) throw new Unparseable("a StorageEntryModifier past 1");
  const kind = c.u8();
  if (kind === 0) c.ty();
  else if (kind === 1) {
    c.vec(() => {
      if (c.u8() > 6) throw new Unparseable("a StorageHasher past 6");
    });
    c.ty();
    c.ty();
  } else throw new Unparseable("a StorageEntryType past 1");
  c.bytes(c.count()); // default
  c.strings();
  if (v === 16) itemDeprecation(c);
}

/** `PalletMetadata` of version `v` (`v14.rs:84-91`, `v15.rs`, `v16.rs:246-270`). */
function palletOf(c: Cursor, v: number): Pallet {
  const name = c.str();
  c.option(() => {
    c.str();
    c.vec(() => storageEntry(c, v));
  });
  const enumTy = (): number => {
    const ty = c.ty();
    if (v === 16) enumDeprecation(c);
    return ty;
  };
  const calls = c.option(enumTy);
  c.option(enumTy); // event
  const constants = new Map<string, { ty: number; value: Uint8Array }>();
  const duplicated = new Set<string>();
  for (const k of c.vec(() => {
    const k = { name: c.str(), ty: c.ty(), value: c.bytes(c.count()) };
    c.strings();
    if (v === 16) itemDeprecation(c);
    return k;
  })) {
    if (constants.has(k.name)) duplicated.add(k.name);
    constants.set(k.name, { ty: k.ty, value: k.value });
  }
  for (const d of duplicated) constants.delete(d);
  c.option(enumTy); // error
  if (v === 16) {
    c.vec(() => {
      c.str();
      c.ty();
      c.strings();
    }); // associated_types
    c.vec(() => {
      c.bytes(32);
      c.str();
      c.vec(() => {
        c.str();
        c.ty();
      });
      c.ty();
      c.strings();
      itemDeprecation(c);
    }); // view_functions
  }
  const index = c.u8();
  if (v >= 15) c.strings();
  if (v === 16) itemDeprecation(c);
  return { name, index, calls, constants };
}

/** An extension as the metadata lists it: its identifier and the type of its explicit bytes. */
export interface Extension {
  readonly identifier: string;
  readonly ty: number;
}

interface Extrinsic {
  /** The extrinsic format versions the runtime declares: V16's `versions`, V14's and V15's `version`. */
  readonly formats: readonly number[];
  readonly address: number;
  readonly signature: number;
  readonly call: number;
  /** Each extension version's extensions in order: V16's by-version map, V14's and V15's list as version 0. */
  readonly byVersion: ReadonlyMap<number, readonly Extension[]>;
}

/** The `apis`, `outer_enums` and `custom` of V15 and V16. */
function tail(c: Cursor, v: number): void {
  c.vec(() => {
    c.str();
    c.vec(() => {
      c.str();
      c.vec(() => {
        c.str();
        c.ty();
      });
      c.ty();
      c.strings();
      if (v === 16) itemDeprecation(c);
    });
    c.strings();
    if (v === 16) {
      c.compact();
      itemDeprecation(c);
    }
  });
  c.ty();
  c.ty();
  c.ty();
  c.vec(() => {
    c.str();
    c.ty();
    c.bytes(c.count());
  });
}

/** A parsed metadata: its version, and, at 14, 15 and 16, its registry, pallets and extrinsic section. */
export type Parsed =
  | { readonly version: number; readonly body?: undefined }
  | { readonly version: 14 | 15 | 16; readonly body: { readonly types: readonly RegistryType[]; readonly pallets: readonly Pallet[]; readonly extrinsic: Extrinsic } };

/**
 * Parses a `RuntimeMetadataPrefixed` (P1 to P4): `meta`, the version byte, and at versions 14, 15 and 16 every field of
 * that version's schema, the pallets included, since the extrinsic section follows them with no length, consuming the
 * bytes exactly; each type id its position, and every id referenced below the count; each `TypeDef` and primitive
 * index known, and the variant indices of a type distinct; in V16 every by-version index below the extensions' count.
 * Any other version is given with no body. Throws `Unparseable`.
 */
export function parseMetadata(bytes: Uint8Array): Parsed {
  const c = new Cursor(bytes);
  for (const m of MAGIC) if (c.u8() !== m) throw new Unparseable("no magic");
  const version = c.u8();
  if (version !== 14 && version !== 15 && version !== 16) return { version };
  const types = registryOf(c);
  const pallets = c.vec(() => palletOf(c, version));
  let extrinsic: Extrinsic;
  if (version === 14) {
    const ty = c.ty();
    const format = c.u8();
    const list = c.vec(() => {
      const e = { identifier: c.str(), ty: c.ty() };
      c.ty();
      return e;
    });
    c.ty(); // the runtime's own type
    const params = types[ty]?.params;
    const [address, call, signature] = ["Address", "Call", "Signature"].map((p) => params?.get(p));
    if (address === undefined || call === undefined || signature === undefined) {
      throw new Unparseable("an UncheckedExtrinsic with no Address, Call or Signature parameter");
    }
    extrinsic = { formats: [format], address, signature, call, byVersion: new Map([[0, list]]) };
  } else if (version === 15) {
    const format = c.u8();
    const address = c.ty();
    const call = c.ty();
    const signature = c.ty();
    c.ty(); // extra
    const list = c.vec(() => {
      const e = { identifier: c.str(), ty: c.ty() };
      c.ty();
      return e;
    });
    c.ty();
    tail(c, version);
    extrinsic = { formats: [format], address, signature, call, byVersion: new Map([[0, list]]) };
  } else {
    const formats = c.vec(() => c.u8());
    const address = c.ty();
    const call = c.ty();
    const signature = c.ty();
    let last = -1;
    const indexes = c.vec(() => {
      const key = c.u8();
      if (key <= last) throw new Unparseable("a map whose keys are not in order");
      last = key;
      return [key, c.vec(() => c.compact())] as const;
    });
    const all = c.vec(() => {
      const e = { identifier: c.str(), ty: c.ty() };
      c.ty(); // implicit
      return e;
    });
    tail(c, version);
    const byVersion = new Map<number, Extension[]>();
    for (const [key, list] of indexes) {
      byVersion.set(
        key,
        list.map((i) => {
          const e = all[i];
          if (e === undefined) throw new Unparseable("a by-version index past the extensions");
          return e;
        }),
      );
    }
    extrinsic = { formats, address, signature, call, byVersion };
  }
  if (c.left !== 0) throw new Unparseable("bytes after the metadata");
  if (c.maxId >= types.length) throw new Unparseable("a type id past the registry");
  return { version, body: { types, pallets, extrinsic } };
}

// ── the layout ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A 32-byte account: `[u8; 32]`, or a composite of one field that is one. */
function isAccount(types: readonly RegistryType[], ty: number): boolean {
  for (let i = 0; i <= types.length; i++) {
    const d = types[ty]!.def;
    if (d.k === "array") return d.len === 32 && isPrimitive(types, d.ty, "u8");
    if (d.k !== "composite" || d.fields.length !== 1) return false;
    ty = d.fields[0]!.ty;
  }
  return false;
}

function isPrimitive(types: readonly RegistryType[], ty: number, p: Primitive): boolean {
  const d = types[ty]!.def;
  return d.k === "primitive" && d.p === p;
}

/** A variant whose variant 0 has one field, a 32-byte account (`MultiAddress::Id`): the variant's index byte 0. */
function isAddress(types: readonly RegistryType[], ty: number): boolean {
  const d = types[ty]!.def;
  if (d.k !== "variant") return false;
  const id = d.variants.find((v) => v.index === 0);
  return id !== undefined && id.fields.length === 1 && isAccount(types, id.fields[0]!.ty);
}

/**
 * The bytes of a compact's value (G1): `u8` to `u128`, by their width; `()`, an empty tuple or composite, none
 * (parity-scale-codec 3.7.3, `src/compact.rs:459-463`); a composite of one such field, its field's; undefined for any
 * other.
 */
function compactWidth(types: readonly RegistryType[], ty: number): number | undefined {
  for (let i = 0; i <= types.length; i++) {
    const d = types[ty]!.def;
    if (d.k === "primitive") return d.p === "u8" || d.p === "u16" || d.p === "u32" || d.p === "u64" || d.p === "u128" ? WIDTH[d.p] : undefined;
    if ((d.k === "tuple" && d.tys.length === 0) || (d.k === "composite" && d.fields.length === 0)) return 0;
    if (d.k !== "composite" || d.fields.length !== 1) return undefined;
    ty = d.fields[0]!.ty;
  }
  return undefined;
}

/** The width of a compact type's value (`compactWidth` of its inner type); undefined for a type that is not a compact. */
function compactOf(types: readonly RegistryType[], ty: number): number | undefined {
  const d = types[ty]!.def;
  return d.k === "compact" ? compactWidth(types, d.ty) : undefined;
}

/** A type as the decoder skips it: its definition, a compact's width, and the fewest bytes it can take (G3). */
interface Kept {
  readonly def: TypeDef;
  readonly width?: number;
  readonly min: number;
}

/**
 * The types reachable from `roots`, each with the fewest bytes it can take; null where they reach a cycle (G2) or a kind
 * the decoder does not take (G1: a compact over anything but `u8` to `u128`, `()` or a composite of one such field; a
 * bit sequence whose store is not `u8` to `u64`). The walk keeps an explicit stack, so no registry can exhaust the
 * call stack.
 */
function keep(types: readonly RegistryType[], roots: readonly number[], into: Map<number, Kept>): boolean {
  const state = new Map<number, "open" | "done">();
  const edges = (d: TypeDef): number[] => {
    switch (d.k) {
      case "composite":
        return d.fields.map((f) => f.ty);
      case "variant":
        return d.variants.flatMap((v) => v.fields.map((f) => f.ty));
      case "sequence":
      case "array":
      case "compact":
        return [d.ty];
      case "tuple":
        return [...d.tys];
      case "bits":
        return [d.store, d.order];
      case "primitive":
        return [];
    }
  };
  for (const root of roots) {
    if (into.has(root)) continue;
    const stack: { ty: number; next: number; edges: number[] }[] = [];
    const push = (ty: number): boolean => {
      const s = state.get(ty);
      if (s === "open") return false;
      if (s === "done") return true;
      state.set(ty, "open");
      stack.push({ ty, next: 0, edges: edges(types[ty]!.def) });
      return true;
    };
    if (!push(root)) return false;
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (top.next < top.edges.length) {
        if (!push(top.edges[top.next++]!)) return false;
        continue;
      }
      stack.pop();
      state.set(top.ty, "done");
      const d = types[top.ty]!.def;
      const min = (ty: number): number => into.get(ty)!.min;
      const sum = (tys: readonly number[]): number => tys.reduce((n, t) => n + min(t), 0);
      let kept: Kept;
      switch (d.k) {
        case "composite":
          kept = { def: d, min: sum(d.fields.map((f) => f.ty)) };
          break;
        case "variant":
          kept = { def: d, min: 1 + (d.variants.length === 0 ? 0 : Math.min(...d.variants.map((v) => sum(v.fields.map((f) => f.ty))))) };
          break;
        case "sequence":
          kept = { def: d, min: 1 };
          break;
        case "array":
          kept = { def: d, min: Math.min(d.len * min(d.ty), Number.MAX_SAFE_INTEGER) };
          break;
        case "tuple":
          kept = { def: d, min: sum(d.tys) };
          break;
        case "primitive":
          kept = { def: d, min: d.p === "str" ? 1 : WIDTH[d.p] };
          break;
        case "compact": {
          const width = compactWidth(types, d.ty);
          if (width === undefined) return false;
          kept = { def: d, width, min: width === 0 ? 0 : 1 };
          break;
        }
        case "bits": {
          const s = types[d.store]!.def;
          if (s.k !== "primitive" || (s.p !== "u8" && s.p !== "u16" && s.p !== "u32" && s.p !== "u64")) return false;
          kept = { def: d, width: WIDTH[s.p], min: 1 };
          break;
        }
      }
      into.set(top.ty, kept);
    }
  }
  return true;
}

/**
 * A slot lcp reads a value from (D6): the index of the one extension of a version with that identifier, where its type
 * has the shape the value needs; `absent` where the identifier is listed more than once or its type has another
 * shape; `none` where the version does not list it.
 */
type Slot = number | "absent" | "none";

/** The decoding of one extension version: its extensions in order, and the slots of the era, nonce and v5 signer. */
interface VersionLayout {
  readonly extensions: readonly Extension[];
  readonly era: Slot;
  readonly nonce: Slot;
  readonly verify: Slot;
}

/** The calls lcp reads (D8), by name, each found only where its pallet and its arguments have the shape lcp reads. */
export type CallKind =
  | "assets.transfer"
  | "assets.transfer_keep_alive"
  | "balances.transfer_allow_death"
  | "balances.transfer_keep_alive"
  | "system.remark"
  | "system.remark_with_event"
  | "utility.batch"
  | "utility.batch_all"
  | "utility.force_batch"
  | "proxy.proxy"
  | "multisig.as_multi_threshold_1";

/**
 * Each call's pallet, name and arguments: `address`, a variant whose variant 0 is a 32-byte account (`MultiAddress`);
 * `compact32` and `compact128`, a compact of `u32` and of `u128`; `bytes`, a `Vec<u8>`; `calls`, a `Vec` of the
 * runtime's call; `call`, the runtime's call; `proxyType`, an `Option` of a variant whose variants have no fields;
 * `accounts`, a `Vec` of 32-byte accounts.
 */
const CALLS: Readonly<Record<CallKind, readonly [pallet: string, call: string, args: readonly (readonly [string, string])[]]>> = {
  "assets.transfer": ["Assets", "transfer", [["id", "compact32"], ["target", "address"], ["amount", "compact128"]]],
  "assets.transfer_keep_alive": ["Assets", "transfer_keep_alive", [["id", "compact32"], ["target", "address"], ["amount", "compact128"]]],
  "balances.transfer_allow_death": ["Balances", "transfer_allow_death", [["dest", "address"], ["value", "compact128"]]],
  "balances.transfer_keep_alive": ["Balances", "transfer_keep_alive", [["dest", "address"], ["value", "compact128"]]],
  "system.remark": ["System", "remark", [["remark", "bytes"]]],
  "system.remark_with_event": ["System", "remark_with_event", [["remark", "bytes"]]],
  "utility.batch": ["Utility", "batch", [["calls", "calls"]]],
  "utility.batch_all": ["Utility", "batch_all", [["calls", "calls"]]],
  "utility.force_batch": ["Utility", "force_batch", [["calls", "calls"]]],
  "proxy.proxy": ["Proxy", "proxy", [["real", "address"], ["force_proxy_type", "proxyType"], ["call", "call"]]],
  "multisig.as_multi_threshold_1": ["Multisig", "as_multi_threshold_1", [["other_signatories", "accounts"], ["call", "call"]]],
};

/** A call lcp reads: its pallet and call index, and, for `proxy.proxy`, the indices of the proxy types. */
export interface CallEntry {
  readonly kind: CallKind;
  readonly pallet: number;
  readonly call: number;
  readonly proxyTypes?: ReadonlySet<number>;
}

/**
 * What lcp keeps of a runtime's metadata: its own `System.Version` (`specName`, `specVersion`), `System.BlockHashCount`,
 * the extrinsic formats it declares, the decoding of each extension version, and the calls lcp reads by their indices.
 * The bytes are dropped once it is made.
 */
export interface Layout {
  readonly specName: string;
  readonly specVersion: number;
  /** `System.BlockHashCount`; undefined where the metadata gives none as a `u32`. */
  readonly blockHashCount: bigint | undefined;
  readonly metadataVersion: 14 | 15 | 16;
  readonly formats: ReadonlySet<number>;
  /** The decoding of a signed v4 item, extension version 0's; null where its types fail G1 or G2. */
  readonly signed: (VersionLayout & { readonly address: number; readonly signature: number; readonly signer: "address" | "absent" }) | null;
  /** The decoding of a v5 general item of each extension version, null where its types fail G1 or G2. */
  readonly general: ReadonlyMap<number, VersionLayout | null>;
  readonly types: ReadonlyMap<number, Kept>;
  /** The calls lcp reads, by `pallet << 8 | call`. */
  readonly calls: ReadonlyMap<number, CallEntry>;
  /** The indices of each call lcp reads, by its kind. */
  readonly callIndex: ReadonlyMap<CallKind, readonly [number, number]>;
}

/** The era's shape (polkadot-sdk `substrate/primitives/runtime/src/generic/era.rs:137-180`): `Immortal` 0, `MortalN` N with one `u8`. */
function isEra(types: readonly RegistryType[], ty: number): boolean {
  const d = types[ty]!.def;
  if (d.k !== "variant" || d.variants.length !== 256) return false;
  return d.variants.every((v) =>
    v.index === 0 ? v.fields.length === 0 : v.fields.length === 1 && isPrimitive(types, v.fields[0]!.ty, "u8"),
  );
}

/** A composite of one field whose type passes `test`. */
function wraps(types: readonly RegistryType[], ty: number, test: (inner: number) => boolean): boolean {
  const d = types[ty]!.def;
  return d.k === "composite" && d.fields.length === 1 && test(d.fields[0]!.ty);
}

/** `VerifySignature` (polkadot-sdk `substrate/frame/verify-signature/src/extension.rs:44-61`): `Disabled` 0, `Signed { signature, account }` 1. */
function isVerify(types: readonly RegistryType[], ty: number): boolean {
  const d = types[ty]!.def;
  if (d.k !== "variant" || d.variants.length !== 2) return false;
  const [a, b] = [d.variants.find((v) => v.index === 0), d.variants.find((v) => v.index === 1)];
  return a !== undefined && a.fields.length === 0 && b !== undefined && b.fields.length === 2 && isAccount(types, b.fields[1]!.ty);
}

function slotOf(extensions: readonly Extension[], identifier: string, shaped: (ty: number) => boolean): Slot {
  const at = extensions.flatMap((e, i) => (e.identifier === identifier ? [i] : []));
  if (at.length === 0) return "none";
  return at.length === 1 && shaped(extensions[at[0]!]!.ty) ? at[0]! : "absent";
}

/** A runtime version's `spec_name` and `spec_version`: the first fields of `RuntimeVersion` (polkadot-sdk `substrate/primitives/version/src/lib.rs:170-190`). */
function versionOf(types: readonly RegistryType[], k: { ty: number; value: Uint8Array }): { specName: string; specVersion: number } {
  const d = types[k.ty]!.def;
  const names = ["spec_name", "impl_name", "authoring_version", "spec_version"];
  const kinds: Primitive[] = ["str", "str", "u32", "u32"];
  // A `Cow<'static, str>` is `str` itself or, in later runtimes, a composite of one `str` field.
  const is = (ty: number, p: Primitive): boolean => isPrimitive(types, ty, p) || (p === "str" && wraps(types, ty, (t) => isPrimitive(types, t, p)));
  if (d.k !== "composite" || d.fields.length < 4 || !names.every((n, i) => d.fields[i]!.name === n && is(d.fields[i]!.ty, kinds[i]!))) {
    throw new Unparseable("a System.Version that is not a RuntimeVersion");
  }
  const c = new Cursor(k.value);
  const specName = c.str();
  c.str();
  c.u32();
  return { specName, specVersion: c.u32() };
}

/**
 * The layout of a parsed metadata with a body (P5, D6, D8, G1, G2): `System.Version` read from its constant, and
 * `System.BlockHashCount`; the decoding of each extension version, a version whose address, signature or extension
 * types reach a cycle or a kind the decoder does not take having none; the slots; and the calls lcp reads by name.
 * Throws `Unparseable` where `System.Version` is not a `RuntimeVersion`.
 */
export function layoutOf(parsed: Parsed & { body: object }): Layout {
  const { types, pallets, extrinsic } = parsed.body;
  const named = (name: string): Pallet | undefined => {
    const all = pallets.filter((p) => p.name === name);
    return all.length === 1 ? all[0] : undefined;
  };
  const system = named("System");
  const version = system?.constants.get("Version");
  if (version === undefined) throw new Unparseable("no System.Version");
  const { specName, specVersion } = versionOf(types, version);
  const count = system!.constants.get("BlockHashCount");
  const blockHashCount =
    count !== undefined && isPrimitive(types, count.ty, "u32") && count.value.length === 4
      ? BigInt(new Cursor(count.value).u32())
      : undefined;

  const kept = new Map<number, Kept>();
  const versionLayout = (extensions: readonly Extension[], roots: readonly number[]): VersionLayout | null => {
    if (!keep(types, [...roots, ...extensions.map((e) => e.ty)], kept)) return null;
    return {
      extensions,
      era: slotOf(extensions, "CheckMortality", (ty) => wraps(types, ty, (t) => isEra(types, t))),
      nonce: slotOf(extensions, "CheckNonce", (ty) => wraps(types, ty, (t) => [4, 8].includes(compactOf(types, t) ?? -1))),
      verify: slotOf(extensions, "VerifyMultiSignature", (ty) => isVerify(types, ty)),
    };
  };
  const zero = extrinsic.byVersion.get(0);
  const signedVersion = zero === undefined ? null : versionLayout(zero, [extrinsic.address, extrinsic.signature]);
  const signed =
    signedVersion === null
      ? null
      : { ...signedVersion, address: extrinsic.address, signature: extrinsic.signature, signer: isAddress(types, extrinsic.address) ? ("address" as const) : ("absent" as const) };
  const general = new Map<number, VersionLayout | null>();
  for (const [e, list] of extrinsic.byVersion) {
    if (parsed.version !== 16 && e !== 0) continue;
    general.set(e, versionLayout(list, []));
  }

  // D8: each pallet by its name and `index`, which the runtime's call must name as the variant of that name, holding
  // the pallet's call type; each call by its name in it, with the arguments lcp reads.
  const calls = new Map<number, CallEntry>();
  const callIndex = new Map<CallKind, readonly [number, number]>();
  const callTy = extrinsic.call;
  const runtimeCall = types[callTy]!.def;
  const shapes: Readonly<Record<string, (ty: number) => boolean>> = {
    address: (ty) => isAddress(types, ty),
    compact32: (ty) => compactOf(types, ty) === 4,
    compact128: (ty) => compactOf(types, ty) === 16,
    bytes: (ty) => {
      const d = types[ty]!.def;
      return d.k === "sequence" && isPrimitive(types, d.ty, "u8");
    },
    calls: (ty) => {
      const d = types[ty]!.def;
      return d.k === "sequence" && d.ty === callTy;
    },
    call: (ty) => ty === callTy,
    accounts: (ty) => {
      const d = types[ty]!.def;
      return d.k === "sequence" && isAccount(types, d.ty);
    },
    proxyType: (ty) => proxyTypesOf(types, ty) !== undefined,
  };
  if (runtimeCall.k === "variant") {
    for (const [kind, [palletName, callName, args]] of Object.entries(CALLS) as [CallKind, (typeof CALLS)[CallKind]][]) {
      const pallet = named(palletName);
      const variant = runtimeCall.variants.filter((v) => v.name === palletName);
      if (pallet === undefined || pallet.calls === undefined || variant.length !== 1) continue;
      const v = variant[0]!;
      if (v.index !== pallet.index || v.fields.length !== 1 || v.fields[0]!.ty !== pallet.calls) continue;
      const palletCalls = types[pallet.calls]!.def;
      if (palletCalls.k !== "variant") continue;
      const found = palletCalls.variants.filter((c) => c.name === callName);
      if (found.length !== 1) continue;
      const call = found[0]!;
      if (call.fields.length !== args.length || !args.every(([name, shape], i) => call.fields[i]!.name === name && shapes[shape]!(call.fields[i]!.ty))) continue;
      const entry: CallEntry =
        kind === "proxy.proxy" ? { kind, pallet: pallet.index, call: call.index, proxyTypes: proxyTypesOf(types, call.fields[1]!.ty)! } : { kind, pallet: pallet.index, call: call.index };
      calls.set((pallet.index << 8) | call.index, entry);
      callIndex.set(kind, [pallet.index, call.index]);
    }
  }
  return {
    specName,
    specVersion,
    blockHashCount,
    metadataVersion: parsed.version,
    formats: new Set(extrinsic.formats),
    signed,
    general,
    types: kept,
    calls,
    callIndex,
  };
}

/** The indices of `Option<ProxyType>`'s proxy types: `None` 0, `Some` 1 of a variant whose variants have no fields. */
function proxyTypesOf(types: readonly RegistryType[], ty: number): ReadonlySet<number> | undefined {
  const d = types[ty]!.def;
  if (d.k !== "variant" || d.variants.length !== 2) return undefined;
  const none = d.variants.find((v) => v.index === 0);
  const some = d.variants.find((v) => v.index === 1);
  if (none === undefined || none.fields.length !== 0 || some === undefined || some.fields.length !== 1) return undefined;
  const inner = types[some.fields[0]!.ty]!.def;
  if (inner.k !== "variant" || !inner.variants.every((v) => v.fields.length === 0)) return undefined;
  return new Set(inner.variants.map((v) => v.index));
}

// ── decoding ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** SCALE `Compact<uN>`, in its shortest mode. */
export function compact(v: bigint): Uint8Array {
  if (v < 1n << 6n) return Uint8Array.of(Number(v << 2n));
  if (v < 1n << 14n) {
    const x = Number((v << 2n) | 1n);
    return Uint8Array.of(x & 0xff, x >> 8);
  }
  if (v < 1n << 30n) {
    const x = (v << 2n) | 2n;
    return Uint8Array.from([0, 1, 2, 3].map((i) => Number((x >> BigInt(8 * i)) & 0xffn)));
  }
  const bytes: number[] = [];
  for (let x = v; x > 0n; x >>= 8n) bytes.push(Number(x & 0xffn));
  return Uint8Array.from([((bytes.length - 4) << 2) | 3, ...bytes]);
}

/**
 * The canonical `Compact` at `at` of a value of `width` bytes, as parity-scale-codec decodes one (3.7.3,
 * `src/compact.rs:467-560`): its value, below 2^(8 × `width`), and the index after it; null for any other bytes.
 */
export function compactAt(b: Uint8Array, at: number, width: number): { value: bigint; next: number } | null {
  const first = b[at];
  if (first === undefined) return null;
  const mode = first & 3;
  let value: bigint;
  let next: number;
  if (mode === 0) {
    value = BigInt(first >> 2);
    next = at + 1;
  } else if (mode === 1 || mode === 2) {
    const size = mode === 1 ? 2 : 4;
    if (at + size > b.length) return null;
    let x = 0n;
    for (let i = size - 1; i >= 0; i--) x = (x << 8n) | BigInt(b[at + i]!);
    value = x >> 2n;
    next = at + size;
  } else {
    const size = (first >> 2) + 4;
    if (size > width || at + 1 + size > b.length) return null;
    let x = 0n;
    for (let i = size; i >= 1; i--) x = (x << 8n) | BigInt(b[at + i]!);
    value = x;
    next = at + 1 + size;
  }
  if (value >= 1n << BigInt(8 * width)) return null;
  const canonical = compact(value);
  if (canonical.length !== next - at) return null;
  for (let i = 0; i < canonical.length; i++) if (canonical[i] !== b[at + i]) return null;
  return { value, next };
}

/**
 * Skips one value of type `ty` at `at`, as SCALE encodes it (G1, G3, G4): the index after it, or null where the bytes do
 * not hold one. A variant's index must be one it lists; a sequence's length and an array's, times the fewest bytes an
 * element can take, must fit in the bytes that remain before any element is read, and elements that take no byte are
 * not iterated; `bool` is 0 or 1, `char` a Unicode scalar value, `str` UTF-8, each compact canonical and within its
 * width. An explicit stack holds the work, each frame a type to skip a number of times.
 */
export function skip(b: Uint8Array, at: number, ty: number, types: ReadonlyMap<number, Kept>): number | null {
  const stack: { ty: number; n: number }[] = [{ ty, n: 1 }];
  const pushAll = (tys: readonly number[]): void => {
    for (let i = tys.length - 1; i >= 0; i--) stack.push({ ty: tys[i]!, n: 1 });
  };
  while (stack.length > 0) {
    const top = stack.pop()!;
    if (top.n > 1) stack.push({ ty: top.ty, n: top.n - 1 });
    const kept = types.get(top.ty)!;
    if (kept.min === 0) continue;
    const d = kept.def;
    switch (d.k) {
      case "composite":
        pushAll(d.fields.map((f) => f.ty));
        break;
      case "tuple":
        pushAll(d.tys);
        break;
      case "variant": {
        const index = b[at];
        const v = index === undefined ? undefined : d.variants.find((x) => x.index === index);
        if (v === undefined) return null;
        at++;
        pushAll(v.fields.map((f) => f.ty));
        break;
      }
      case "sequence":
      case "array": {
        let n: number;
        if (d.k === "sequence") {
          const length = compactAt(b, at, 4);
          if (length === null) return null;
          at = length.next;
          n = Number(length.value);
        } else n = d.len;
        const min = types.get(d.ty)!.min;
        if (min === 0 || n === 0) break;
        if (n * min > b.length - at) return null;
        stack.push({ ty: d.ty, n });
        break;
      }
      case "primitive": {
        if (d.p === "str") {
          const length = compactAt(b, at, 4);
          if (length === null || Number(length.value) > b.length - length.next) return null;
          try {
            UTF8.decode(b.subarray(length.next, length.next + Number(length.value)));
          } catch {
            return null;
          }
          at = length.next + Number(length.value);
          break;
        }
        const w = WIDTH[d.p];
        if (at + w > b.length) return null;
        if (d.p === "bool" && b[at]! > 1) return null;
        if (d.p === "char") {
          const c = (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16)) + b[at + 3]! * 2 ** 24;
          if (c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) return null;
        }
        at += w;
        break;
      }
      case "compact": {
        const c = compactAt(b, at, kept.width!);
        if (c === null) return null;
        at = c.next;
        break;
      }
      case "bits": {
        const length = compactAt(b, at, 4);
        if (length === null) return null;
        const store = kept.width! * 8;
        const bytes = Math.ceil(Number(length.value) / store) * kept.width!;
        if (bytes > b.length - length.next) return null;
        at = length.next + bytes;
        break;
      }
    }
  }
  return at;
}

/** A signed extrinsic's era: mortal, with its period and phase, or immortal. */
export type Era = { readonly period: number; readonly phase: number } | "immortal";

/**
 * The era at `at`, as polkadot-sdk's `Era` decodes it (`substrate/primitives/runtime/src/generic/era.rs:118-135`):
 * `Immortal`, one zero byte, or `MortalN`, its index and a `u8`, the period 2 << (e mod 16) and the phase (e >> 4)
 * times max(period >> 12, 1) of the two bytes e. Null where the bytes hold no such era.
 */
export function eraAt(xt: Uint8Array, at: number): { era: Era; next: number } | null {
  const first = xt[at];
  if (first === undefined) return null;
  if (first === 0) return { era: "immortal", next: at + 1 };
  const second = xt[at + 1];
  if (second === undefined) return null;
  const encoded = first + (second << 8);
  const period = 2 << encoded % 16;
  const quantize = Math.max(period >> 12, 1);
  const phase = (encoded >> 4) * quantize;
  return period >= 4 && phase < period ? { era: { period, phase }, next: at + 2 } : null;
}

/**
 * A signed v4 or v5 general item's preamble, decoded by its runtime's layout. `signer` is the 32-byte account it is
 * signed by, null where it names none, and undefined where the layout cannot tell (D6). `era` and `nonce` are those of
 * its `CheckMortality` and `CheckNonce`, undefined where the version has no such slot. The signature, where the item
 * carries one, is `sigStart` to `sigEnd`; they are equal where it carries none. `call` is where its call begins.
 */
export interface Preamble {
  readonly format: "signed" | "general";
  readonly signer: Uint8Array | null | undefined;
  readonly era: Era | undefined;
  readonly nonce: bigint | undefined;
  readonly sigStart: number;
  readonly sigEnd: number;
  readonly call: number;
}

/**
 * The preamble of the item `xt`, its length prefix included, under `layout` (D1 to D7): the length prefix equal to the
 * bytes that follow; `0x84`, a signed v4 item, whose format 4 the runtime declares, its address and signature, then
 * extension version 0's extensions; or `0x45`, a v5 general item, whose format 5 the runtime declares, its extension
 * version a key of the layout's, then that version's extensions; each extension skipped by its type, whatever its
 * identifier, the slots read where the layout found them. Null for any other byte, a version with no decoding, or bytes
 * that do not hold the preamble.
 */
export function preambleOf(xt: Uint8Array, layout: Layout): Preamble | null {
  const length = compactAt(xt, 0, 4);
  if (length === null || length.value !== BigInt(xt.length - length.next)) return null;
  let at = length.next;
  const format = xt[at++];
  let version: VersionLayout | null | undefined;
  let signer: Uint8Array | null | undefined = null;
  let sigStart = at;
  let sigEnd = at;
  if (format === 0x84) {
    const signed = layout.signed;
    if (!layout.formats.has(4) || signed === null) return null;
    version = signed;
    const end = skip(xt, at, signed.address, layout.types);
    if (end === null) return null;
    signer = signed.signer === "absent" ? undefined : xt[at] === 0 ? xt.subarray(at + 1, at + 33) : null;
    sigStart = end;
    const sig = skip(xt, end, signed.signature, layout.types);
    if (sig === null) return null;
    sigEnd = at = sig;
  } else if (format === 0x45) {
    const e = xt[at++];
    if (!layout.formats.has(5) || e === undefined) return null;
    version = layout.general.get(e);
    if (version === undefined || version === null) return null;
    sigStart = sigEnd = at;
    if (version.verify === "absent") signer = undefined;
  } else return null;
  let era: Era | undefined;
  let nonce: bigint | undefined;
  for (const [i, e] of version.extensions.entries()) {
    const start = at;
    const end = skip(xt, at, e.ty, layout.types);
    if (end === null) return null;
    if (i === version.era) era = eraAt(xt, start)?.era;
    else if (i === version.nonce) nonce = compactAt(xt, start, 8)?.value;
    else if (i === version.verify && format === 0x45 && xt[start] === 1) {
      const signed = layout.types.get(e.ty)!.def;
      const signatureTy = signed.k === "variant" ? signed.variants.find((v) => v.index === 1)!.fields[0]!.ty : -1;
      const sig = skip(xt, start + 1, signatureTy, layout.types)!;
      [sigStart, sigEnd, signer] = [start + 1, sig, xt.subarray(sig, sig + 32)];
    }
    at = end;
  }
  return { format: format === 0x84 ? "signed" : "general", signer, era, nonce, sigStart, sigEnd, call: at };
}
