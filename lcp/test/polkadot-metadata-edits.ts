// The byte places of a real metadata that the constructed controls edit, found by a walk of the bytes apart from the
// package's own parse: each registry type's fields and variants and the type ids they name, a compact's inner type,
// and, in a V14 metadata, each pallet's index; and the edits themselves.
import { compact as compactBytes } from "../src/internal/polkadot-metadata.js";

/** A type id as the registry writes it: where its `Compact<u32>` begins, and its length. */
export interface IdAt {
  at: number;
  length: number;
}
export interface TypeAt {
  /** A composite's fields' type ids. */
  fields: IdAt[];
  /** A variant's variants: each one's name, where its index byte is, and its fields' type ids. */
  variants: { name: string; at: number; fields: IdAt[] }[];
  /** A compact's inner type id. */
  inner?: IdAt;
}

/** A walk of the bytes of a metadata from its registry: its types, and where the registry ends. */
export function registryOffsets(b: Uint8Array): TypeAt[] & { end: number } {
  let at = 5;
  const compactAt = (): number => {
    const mode = b[at]! & 3;
    const size = [1, 2, 4, 5 + (b[at]! >> 2)][mode]!;
    let v = 0;
    for (let i = size - 1; i >= 0; i--) v = v * 256 + b[at + i]!;
    at += size;
    return mode === 3 ? Math.floor(v / 256) : Math.floor(v / 4);
  };
  const idAt = (): IdAt => {
    const start = at;
    compactAt();
    return { at: start, length: at - start };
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
  const fields = (out: IdAt[]): void =>
    vec(() => {
      option(str);
      out.push(idAt());
      option(str);
      vec(str);
    });
  const types = [] as unknown as TypeAt[] & { end: number };
  vec(() => {
    const t: TypeAt = { fields: [], variants: [] };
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
        const f: IdAt[] = [];
        fields(f);
        t.variants.push({ name, at: at++, fields: f });
        vec(str);
      });
    } else if (kind === 2) compactAt();
    else if (kind === 6) t.inner = idAt();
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
  types.end = at;
  return types;
}

/**
 * Where the index byte of the pallet `name` is in a V14 metadata (frame-metadata v23.0.1, `v14.rs`): each pallet's name,
 * its storage, calls, event, constants and error, then its index.
 */
export function v14PalletIndexAt(b: Uint8Array, name: string): number {
  if (b[4] !== 14) throw new Error("not V14");
  let at = registryOffsets(b).end;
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
  const bytes = (): void => {
    const n = compactAt();
    at += n;
  };
  let found = -1;
  vec(() => {
    const pallet = str();
    option(() => {
      str();
      vec(() => {
        str();
        at++;
        if (b[at++] === 0) compactAt();
        else {
          vec(() => at++);
          compactAt();
          compactAt();
        }
        bytes();
        vec(str);
      });
    });
    option(compactAt);
    option(compactAt);
    vec(() => {
      str();
      compactAt();
      bytes();
      vec(str);
    });
    option(compactAt);
    if (pallet === name) found = at;
    at++;
  });
  if (found < 0) throw new Error(`no pallet ${name}`);
  return found;
}

/** The first index at or after `from` where `needle` is in `b`; -1 where it is not. */
export function find(b: Uint8Array, needle: readonly number[], from = 0): number {
  outer: for (let i = from; i + needle.length <= b.length; i++) {
    for (let j = 0; j < needle.length; j++) if (b[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** The index after the last place `name` is written with its `Compact<u32>` length: an extension list's entry. */
export function afterLastName(b: Uint8Array, name: string): number {
  const needle = [...compactBytes(BigInt(name.length)), ...new TextEncoder().encode(name)];
  let last = -1;
  for (let i = find(b, needle); i >= 0; i = find(b, needle, i + 1)) last = i;
  if (last < 0) throw new Error(`no ${name}`);
  return last + needle.length;
}

/** `b` with the type id at `id` made `ty`, its `Compact<u32>` of whatever length. */
export function retyped(b: Uint8Array, id: IdAt, ty: number): Uint8Array {
  return Uint8Array.from([...b.subarray(0, id.at), ...compactBytes(BigInt(ty)), ...b.subarray(id.at + id.length)]);
}

/** The type id written at `at`: its place and length. */
export function idAt(b: Uint8Array, at: number): IdAt {
  const mode = b[at]! & 3;
  return { at, length: [1, 2, 4, 5 + (b[at]! >> 2)][mode]! };
}
