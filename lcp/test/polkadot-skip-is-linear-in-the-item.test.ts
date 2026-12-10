// Skipping an item's value took work of its bytes times the depth of the registry's types: a type made of a chain of
// composites of one field each was walked whole for every byte of it, so an endpoint serving metadata with such a chain
// as an array's element, and an item of that array, could stall a read for hours (the U1 review measured 6.3 s for
// 1,000 bytes at depth 100,000). Each type is now resolved once per metadata to the shape the skipper takes: a type of
// one field taking bytes is given its field's shape, a fixed run of integers is skipped at once, and every value the
// skipper visits takes a byte or holds two values that do.
//
// The registries are constructed: the chain of the review's measure, ending in a `u8`, and the same ending in a `bool`,
// which the skipper checks byte by byte, each as an array's element. The work is counted, never clocked: each shape the
// skipper looks up.
import { describe, expect, it } from "vitest";
import { shapesFor, skip, type RegistryType, type Shape, type Shapes, type TypeDef } from "../src/internal/polkadot-metadata.js";

/** `types` with a chain of `depth` composites of one field over `leaf`, at ids 0 to `depth`, and an array of `n` of it after them. */
function chain(depth: number, leaf: TypeDef, n: number): { types: RegistryType[]; array: number } {
  const types: RegistryType[] = [];
  for (let i = 0; i < depth; i++) types.push({ params: new Map(), def: { k: "composite", fields: [{ name: undefined, ty: i + 1 }] } });
  types.push({ params: new Map(), def: leaf });
  types.push({ params: new Map(), def: { k: "array", len: n, ty: 0 } });
  return { types, array: depth + 1 };
}

/** `shapes`, its lookups counted. */
function counted(shapes: Shapes): { shapes: Shapes; looked: () => number } {
  let n = 0;
  const map = new Map<number, Shape | null>(shapes);
  const get = map.get.bind(map);
  map.get = (k: number) => (n++, get(k));
  return { shapes: map, looked: () => n };
}

describe("skipping a value of a deep type", () => {
  const DEPTH = 100_000;
  const N = 1_000;

  it("an array of 1,000 elements, each a chain of 100,000 one-field composites over a u8: one lookup, whatever the depth", () => {
    const { types, array } = chain(DEPTH, { k: "primitive", p: "u8" }, N);
    const { shapes, looked } = counted(shapesFor(types, [array])!);
    expect(skip(new Uint8Array(N), 0, array, shapes)).toBe(N);
    expect(looked()).toBe(1);
  });

  it("the same over a bool, which is checked byte by byte: one lookup a byte, and a byte that is no bool refused", () => {
    const { types, array } = chain(DEPTH, { k: "primitive", p: "bool" }, N);
    const { shapes, looked } = counted(shapesFor(types, [array])!);
    const bytes = new Uint8Array(N).fill(1);
    expect(skip(bytes, 0, array, shapes)).toBe(N);
    expect(looked()).toBeLessThanOrEqual(2 * N + 1);
    bytes[N - 1] = 2;
    expect(skip(bytes, 0, array, shapes)).toBeNull();
  });
});
