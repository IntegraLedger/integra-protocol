/**
 * A runtime's metadata, as lcp reads it to decode the extrinsics that runtime executed: the SCALE
 * `RuntimeMetadataPrefixed` of frame-metadata v23.0.1 (`frame-metadata/src/lib.rs:83-170`), at versions 14, 15 and 16
 * (`v14.rs`, `v15.rs`, `v16.rs`), over scale-info 2.11.6's portable registry (`src/portable.rs`, `src/ty/`), parsed
 * once and kept as the layout below; and the generic SCALE decoder that skips, by that layout, every explicit type
 * before an extrinsic's call and the call itself, by the runtime's call type.
 *
 * Every length is checked against the bytes that remain before it is used, and nothing here recurses on input: the
 * parse is linear in the bytes, and every walk of the type graph and of an item keeps an explicit stack. Each type is
 * resolved once per metadata to the shape the skipper takes (`Shape`), its fields that take no byte dropped and a type
 * that holds one field taking bytes made that field, so that every value the skipper visits takes a byte or holds two
 * that do: skipping an item takes work linear in its bytes, however deep the registry, and no metadata, however made,
 * can exhaust the stack.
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

/** A type of the portable registry: its type parameters by name, and its definition. */
export interface RegistryType {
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

/**
 * A type as the skipper takes it, resolved once per metadata (G1, G3, G4), its fields and elements named by their type
 * ids, each of which `Shapes` resolves in turn; `min`, the fewest bytes a value of it takes, at least one. `bytes`, a
 * value of `n` bytes that holds nothing to check: an integer, or a composite, tuple or array of them. `all`, a composite
 * or tuple of two or more fields that take bytes, in order. `variant`, one index byte, which must be one it lists, then
 * that variant's fields that take bytes. `seq`, a `Compact<u32>` length, then that many values of `of`, or none where its
 * element takes no byte; `array`, `len` values of `of`, two or more. `bool`, one byte, 0 or 1; `char`, four bytes of a
 * Unicode scalar value; `str`, a `Compact<u32>` length and that many bytes of UTF-8; `compact`, a canonical `Compact` of
 * a value of `width` bytes; `bits`, a `Compact<u32>` count of bits, then whole store units of `width` bytes.
 */
export type Shape =
  | { readonly k: "bytes"; readonly n: number; readonly min: number }
  | { readonly k: "all"; readonly of: readonly number[]; readonly min: number }
  | { readonly k: "variant"; readonly by: readonly (readonly number[] | undefined)[]; readonly min: number }
  | { readonly k: "seq"; readonly of: number | undefined; readonly ofMin: number; readonly min: number }
  | { readonly k: "array"; readonly len: number; readonly of: number; readonly ofMin: number; readonly min: number }
  | { readonly k: "bool"; readonly min: number }
  | { readonly k: "char"; readonly min: number }
  | { readonly k: "str"; readonly min: number }
  | { readonly k: "compact"; readonly width: number; readonly min: number }
  | { readonly k: "bits"; readonly width: number; readonly min: number };

/**
 * The shape of each type a layout keeps, by its type id: null for a type that takes no byte, which the skipper passes
 * without reading; and a type that holds one field taking bytes, or an array of one element, given its field's shape.
 */
export type Shapes = ReadonlyMap<number, Shape | null>;

/** At most `Number.MAX_SAFE_INTEGER`: a size past every item, which the skipper refuses against the bytes. */
const capped = (n: number): number => (n > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : n);

/**
 * Resolves the types reachable from `roots` to their shapes, into `into`, which may hold those of other roots already;
 * false, adding none, where they reach a kind the decoder does not take (G1: a compact over anything but `u8` to `u128`,
 * `()` or a composite of one such field; a bit sequence whose store is not `u8` to `u64`), or a cycle that takes no byte
 * (G2): one through composites, tuples and arrays alone, which a value could follow for ever. A cycle through a variant
 * or a sequence takes a byte each time round, as the runtime's call does through a batch's `Vec` of calls and a
 * wrapper's call; the bytes bound it. Each type is resolved once: a type that takes no byte, a field of none and every
 * composite, tuple or array of such, to null; a fixed run of integers to `bytes`; a composite or tuple holding one field
 * that takes bytes, and an array of one element, to its field's shape; so that every value the skipper visits takes a
 * byte or holds two values that do. Every walk keeps an explicit stack.
 */
function shapesOf(types: readonly RegistryType[], roots: readonly number[], into: Map<number, Shape | null>): boolean {
  // The types reachable from the roots that `into` does not hold, through every field, variant and element.
  const fresh: number[] = [];
  const reached = new Set<number>();
  const todo: number[] = [...roots];
  while (todo.length > 0) {
    const t = todo.pop()!;
    if (into.has(t) || reached.has(t)) continue;
    reached.add(t);
    fresh.push(t);
    const d = types[t]!.def;
    switch (d.k) {
      case "composite":
        for (const f of d.fields) todo.push(f.ty);
        break;
      case "variant":
        for (const v of d.variants) for (const f of v.fields) todo.push(f.ty);
        break;
      case "tuple":
        for (const x of d.tys) todo.push(x);
        break;
      case "sequence":
      case "array":
        todo.push(d.ty);
        break;
      case "compact":
        if (compactWidth(types, d.ty) === undefined) return false;
        break;
      case "bits": {
        const s = types[d.store]!.def;
        if (s.k !== "primitive" || (s.p !== "u8" && s.p !== "u16" && s.p !== "u32" && s.p !== "u64")) return false;
        break;
      }
      case "primitive":
        break;
    }
  }

  // The fresh types in an order in which each comes after the fields it holds whatever the bytes say: a composite's and
  // a tuple's fields, and an array's element where it has one. A cycle through these edges alone takes no byte (G2).
  const inner = (d: TypeDef): readonly number[] => {
    if (d.k === "composite") return d.fields.map((f) => f.ty);
    if (d.k === "tuple") return d.tys;
    if (d.k === "array" && d.len > 0) return [d.ty];
    return [];
  };
  const order: number[] = [];
  const state = new Map<number, "open" | "done">();
  for (const root of fresh) {
    if (state.has(root)) continue;
    state.set(root, "open");
    const stack: { t: number; i: number; tys: readonly number[] }[] = [{ t: root, i: 0, tys: inner(types[root]!.def) }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (top.i < top.tys.length) {
        const c = top.tys[top.i++]!;
        if (into.has(c)) continue;
        const at = state.get(c);
        if (at === "open") return false;
        if (at === undefined) {
          state.set(c, "open");
          stack.push({ t: c, i: 0, tys: inner(types[c]!.def) });
        }
        continue;
      }
      stack.pop();
      state.set(top.t, "done");
      order.push(top.t);
    }
  }

  // First, of each fresh type: whether it takes no byte, the bytes of a fixed run of integers, and the fewest bytes.
  const info = new Map<number, { none: boolean; fixed: number | undefined; min: number }>();
  const none = (t: number): boolean => (into.has(t) ? into.get(t) === null : info.get(t)!.none);
  const sizeOf = (t: number): number | undefined => {
    if (!into.has(t)) return info.get(t)!.fixed;
    const k = into.get(t)!;
    return k === null ? 0 : k.k === "bytes" ? k.n : undefined;
  };
  const least = (t: number): number => (into.has(t) ? (into.get(t)?.min ?? 0) : info.get(t)!.min);
  for (const t of order) {
    const d = types[t]!.def;
    switch (d.k) {
      case "primitive": {
        const checked = d.p === "bool" || d.p === "char" || d.p === "str";
        info.set(t, { none: false, fixed: checked ? undefined : WIDTH[d.p], min: d.p === "str" ? 1 : WIDTH[d.p] });
        break;
      }
      case "compact": {
        const width = compactWidth(types, d.ty)!;
        info.set(t, { none: width === 0, fixed: width === 0 ? 0 : undefined, min: width === 0 ? 0 : 1 });
        break;
      }
      case "variant":
      case "sequence":
      case "bits":
        info.set(t, { none: false, fixed: undefined, min: 1 });
        break;
      case "composite":
      case "tuple":
      case "array": {
        const tys = inner(d);
        const sizes = tys.map(sizeOf);
        const times = d.k === "array" ? d.len : 1;
        const fixed = sizes.every((n) => n !== undefined) ? capped(times * sizes.reduce((a, n) => a! + n!, 0)!) : undefined;
        const min = capped(times * tys.reduce((a, x) => a + least(x), 0));
        info.set(t, { none: fixed === 0, fixed, min });
        break;
      }
    }
  }

  // Then the shape of each, in the same order, so that a type given its one field's shape finds it made.
  const made = new Map<number, Shape | null>();
  const shape = (t: number): Shape | null => (made.has(t) ? made.get(t)! : into.get(t)!);
  for (const t of order) {
    const d = types[t]!.def;
    const { none: takesNone, fixed, min } = info.get(t)!;
    let s: Shape | null;
    if (takesNone) s = null;
    else if (fixed !== undefined) s = { k: "bytes", n: fixed, min: fixed };
    else {
      switch (d.k) {
        case "primitive":
          s = { k: d.p as "bool" | "char" | "str", min };
          break;
        case "compact":
          s = { k: "compact", width: compactWidth(types, d.ty)!, min };
          break;
        case "bits":
          s = { k: "bits", width: WIDTH[(types[d.store]!.def as { p: Primitive }).p], min };
          break;
        case "variant": {
          const by: (readonly number[] | undefined)[] = [];
          for (const v of d.variants) by[v.index] = v.fields.map((f) => f.ty).filter((x) => !none(x));
          s = { k: "variant", by, min };
          break;
        }
        case "sequence":
          s = none(d.ty) ? { k: "seq", of: undefined, ofMin: 0, min } : { k: "seq", of: d.ty, ofMin: least(d.ty), min };
          break;
        case "array":
          s = d.len === 1 ? shape(d.ty) : { k: "array", len: d.len, of: d.ty, ofMin: least(d.ty), min };
          break;
        case "composite":
        case "tuple": {
          const taking = inner(d).filter((x) => !none(x));
          s = taking.length === 1 ? shape(taking[0]!) : { k: "all", of: taking, min };
          break;
        }
      }
    }
    made.set(t, s);
  }
  for (const [t, s] of made) into.set(t, s);
  return true;
}

/** The shapes of the types `roots` reach in the registry `types` (`shapesOf`); null where they fail G1 or G2. */
export function shapesFor(types: readonly RegistryType[], roots: readonly number[]): Shapes | null {
  const into = new Map<number, Shape | null>();
  return shapesOf(types, roots, into) ? into : null;
}

/**
 * A slot lcp reads a value from (D6): the index of the one extension of a version with that identifier, where its type
 * has the shape the value needs; `absent` where the identifier is listed more than once or its type has another
 * shape; `none` where the version does not list it.
 */
type Slot = number | "absent" | "none";

/**
 * The decoding of one extension version: its extensions in order, and the slots of the era, nonce and v5 signer; with
 * the signer's slot, the type of the signature its `Signed` variant holds before the account.
 */
interface VersionLayout {
  readonly extensions: readonly Extension[];
  readonly era: Slot;
  readonly nonce: Slot;
  readonly verify: Slot;
  readonly verifySignature?: number;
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
 * the extrinsic formats it declares, the decoding of each extension version, its call type, the shape of each type
 * these reach, and the calls lcp reads by their indices. The bytes are dropped once it is made.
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
  /**
   * The decoding of a v5 general item of each extension version, null where its types fail G1 or G2: under V16 each
   * version its by-version map lists; under V14 and V15, which describe extension version 0 alone, that version.
   */
  readonly general: ReadonlyMap<number, VersionLayout | null>;
  /** The runtime's call type (`RuntimeCall`), by which every item's call is skipped; null where its types fail G1 or G2. */
  readonly call: number | null;
  /** The shape of each type the address, the signature, each extension version and the call type reach. */
  readonly shapes: Shapes;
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
 * types reach a cycle that takes no byte or a kind the decoder does not take having none; the call type, which none
 * where its types do; the slots; and the calls lcp reads by name. Throws `Unparseable` where `System.Version` is not a
 * `RuntimeVersion`.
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

  const kept = new Map<number, Shape | null>();
  const versionLayout = (extensions: readonly Extension[], roots: readonly number[]): VersionLayout | null => {
    if (!shapesOf(types, [...roots, ...extensions.map((e) => e.ty)], kept)) return null;
    const verify = slotOf(extensions, "VerifyMultiSignature", (ty) => isVerify(types, ty));
    const verifyTy = typeof verify === "number" ? types[extensions[verify]!.ty]!.def : undefined;
    return {
      extensions,
      era: slotOf(extensions, "CheckMortality", (ty) => wraps(types, ty, (t) => isEra(types, t))),
      nonce: slotOf(extensions, "CheckNonce", (ty) => wraps(types, ty, (t) => [4, 8].includes(compactOf(types, t) ?? -1))),
      verify,
      ...(verifyTy?.k === "variant" ? { verifySignature: verifyTy.variants.find((v) => v.index === 1)!.fields[0]!.ty } : {}),
    };
  };
  const zero = extrinsic.byVersion.get(0);
  const signedVersion = zero === undefined ? null : versionLayout(zero, [extrinsic.address, extrinsic.signature]);
  const signed =
    signedVersion === null
      ? null
      : { ...signedVersion, address: extrinsic.address, signature: extrinsic.signature, signer: isAddress(types, extrinsic.address) ? ("address" as const) : ("absent" as const) };
  const general = new Map<number, VersionLayout | null>();
  for (const [e, list] of extrinsic.byVersion) general.set(e, versionLayout(list, []));
  // D7: every item's call is skipped by the runtime's call type, which holds itself through a batch's calls and a
  // wrapper's call, each time round past a byte.
  const call = shapesOf(types, [extrinsic.call], kept) ? extrinsic.call : null;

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
    call,
    shapes: kept,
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
 * `MAX_EXTRINSIC_DEPTH`, 256: the depth to which a runtime decodes an extrinsic it applies or validates (polkadot-sdk at
 * polkadot-stable2611, `substrate/frame/support/src/lib.rs:39`, `substrate/frame/executive/src/lib.rs:873-877`,
 * `:972-976`), parity-scale-codec counting a level at each `Vec` of other than bytes and each `Box` it decodes (3.7.3,
 * `src/codec.rs:533`, `:547`, `:1179`). A call held in a call is held through one or the other, so no extrinsic a
 * runtime executed nests its calls deeper than this.
 */
export const CALL_DEPTH = 256;

/**
 * Skips one value of type `ty` at `at`, as SCALE encodes it, by `shapes` (G1, G3, G4): the index after it, or null where
 * the bytes do not hold one. A variant's index must be one it lists; a sequence's length and an array's, times the
 * fewest bytes an element takes, must fit in the bytes that remain before any element is read, and an element that
 * takes no byte is not read; `bool` is 0 or 1, `char` a Unicode scalar value, `str` UTF-8, each compact canonical and
 * within its width. Where `call` is given, the shape of the runtime's call, a call within the value is one level deeper
 * than the call that holds it, the value's own call level 0, and a call deeper than `CALL_DEPTH` is no value the
 * runtime decodes. An explicit stack holds the work, each frame a type to skip a number of times; every value it visits
 * takes a byte or holds two that do, so the work is linear in the bytes skipped.
 */
export function skip(b: Uint8Array, at: number, ty: number, shapes: Shapes, call?: Shape): number | null {
  /** A frame that ends a call, the level it opened closing. */
  const CLOSE = -1;
  const ids: number[] = [ty];
  const times: number[] = [1];
  let depth = -1;
  while (ids.length > 0) {
    const id = ids.pop()!;
    const n = times.pop()!;
    if (id === CLOSE) {
      depth--;
      continue;
    }
    if (n > 1) {
      ids.push(id);
      times.push(n - 1);
    }
    const s = shapes.get(id);
    if (s === undefined) return null;
    if (s === null) continue;
    if (s === call) {
      if (++depth > CALL_DEPTH) return null;
      ids.push(CLOSE);
      times.push(1);
    }
    switch (s.k) {
      case "bytes":
        if (s.n > b.length - at) return null;
        at += s.n;
        break;
      case "all":
        for (let i = s.of.length - 1; i >= 0; i--) {
          ids.push(s.of[i]!);
          times.push(1);
        }
        break;
      case "variant": {
        const index = b[at];
        const fields = index === undefined ? undefined : s.by[index];
        if (fields === undefined) return null;
        at++;
        for (let i = fields.length - 1; i >= 0; i--) {
          ids.push(fields[i]!);
          times.push(1);
        }
        break;
      }
      case "seq":
      case "array": {
        let count: number;
        if (s.k === "seq") {
          const length = compactAt(b, at, 4);
          if (length === null) return null;
          at = length.next;
          count = Number(length.value);
        } else count = s.len;
        // Elements that take no byte are not read, whatever their count (G3).
        if (s.of === undefined || count === 0) break;
        if (count * s.ofMin > b.length - at) return null;
        ids.push(s.of);
        times.push(count);
        break;
      }
      case "bool":
        if (at >= b.length || b[at]! > 1) return null;
        at++;
        break;
      case "char": {
        if (at + 4 > b.length) return null;
        const c = (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16)) + b[at + 3]! * 2 ** 24;
        if (c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) return null;
        at += 4;
        break;
      }
      case "str": {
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
      case "compact": {
        const c = compactAt(b, at, s.width);
        if (c === null) return null;
        at = c.next;
        break;
      }
      case "bits": {
        const length = compactAt(b, at, 4);
        if (length === null) return null;
        const bytes = Math.ceil(Number(length.value) / (s.width * 8)) * s.width;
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
 * A signed v4 or v5 general item, decoded whole by its runtime's layout: its preamble, and where its call begins, the
 * call ending where the item ends. `signer` is the 32-byte account it is signed by, null where it names none, and
 * undefined where the layout cannot tell (D6). `era` and `nonce` are those of its `CheckMortality` and `CheckNonce`,
 * undefined where the version has no such slot or its bytes hold no valid value there. The signature, where the item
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
 * The item `xt`, its length prefix included, decoded whole under `layout` (D1 to D7), or null: the length prefix equal
 * to the bytes that follow; `0x84`, a signed v4 item, whose format 4 the runtime declares, its address and signature,
 * then extension version 0's extensions; or `0x45`, a v5 general item, whose format 5 a V16 metadata declares (a V14 or
 * V15 one, which declares only the runtime's lowest format and describes extension version 0 alone, takes version 0),
 * its extension version a key of the layout's, then that version's extensions; each extension skipped by its type,
 * whatever its identifier, the slots read where the layout found them; then the call, skipped by the runtime's call
 * type, the calls it holds as deep as the runtime decodes them (`CALL_DEPTH`), which must end exactly where the item
 * ends. Only that exact end shows the layout to be the one the item was encoded by, against a wrong type in the
 * metadata, an extension the runtime's metadata builder listed under another's identifier, and metadata of another
 * runtime: so no value of an item is given unless the whole item decodes. Null for any other byte, a version or call
 * type with no decoding, or bytes that do not hold the item exactly.
 */
export function preambleOf(xt: Uint8Array, layout: Layout): Preamble | null {
  if (layout.call === null) return null;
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
    const end = skip(xt, at, signed.address, layout.shapes);
    if (end === null) return null;
    signer = signed.signer === "absent" ? undefined : xt[at] === 0 ? xt.subarray(at + 1, at + 33) : null;
    sigStart = end;
    const sig = skip(xt, end, signed.signature, layout.shapes);
    if (sig === null) return null;
    sigEnd = at = sig;
  } else if (format === 0x45) {
    const e = xt[at++];
    if (e === undefined || (layout.metadataVersion === 16 && !layout.formats.has(5))) return null;
    version = layout.general.get(e);
    if (version === undefined || version === null) return null;
    sigStart = sigEnd = at;
    if (version.verify === "absent") signer = undefined;
  } else return null;
  let era: Era | undefined;
  let nonce: bigint | undefined;
  for (const [i, e] of version.extensions.entries()) {
    const start = at;
    const end = skip(xt, at, e.ty, layout.shapes);
    if (end === null) return null;
    if (i === version.era) era = eraAt(xt, start)?.era;
    else if (i === version.nonce) nonce = compactAt(xt, start, 8)?.value;
    else if (i === version.verify && format === 0x45 && xt[start] === 1) {
      const sig = skip(xt, start + 1, version.verifySignature!, layout.shapes)!;
      [sigStart, sigEnd, signer] = [start + 1, sig, xt.subarray(sig, sig + 32)];
    }
    at = end;
  }
  // D7: the call, by the runtime's call type, must end where the item ends.
  const call = layout.shapes.get(layout.call);
  if (skip(xt, at, layout.call, layout.shapes, call ?? undefined) !== xt.length) return null;
  return { format: format === 0x84 ? "signed" : "general", signer, era, nonce, sigStart, sigEnd, call: at };
}
