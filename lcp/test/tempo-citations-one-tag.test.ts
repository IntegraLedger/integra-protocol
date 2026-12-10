// Every citation of Tempo's node source names one release, tempo/v1.19.3, the one both public endpoints run: the
// citations had mixed it with commits c8b89f9b and 7d4fd03, and with crates/revm/, a path no release since holds, so a
// reader could not tell which lines were meant. A recorded node build's provenance (test/fixtures) is no citation.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const LCP = new URL("../", import.meta.url);
const DOCS = new URL("../../docs/", import.meta.url);
const SELF = new URL(import.meta.url).pathname;

/** The text files under `dir`, but the recorded fixtures and this file. */
function files(dir: URL): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|md|json)$/.test(f) && !f.includes("node_modules") && !f.startsWith("dist") && !f.includes("fixtures"))
    .map((f) => new URL(f, dir).pathname)
    .filter((f) => f !== SELF);
}

describe("Tempo's node source is cited at one release", () => {
  it("no citation names a commit of tempoxyz/tempo, or a path the release does not hold", () => {
    const commit = new RegExp(["tempoxyz", "/tempo(?:@| `?)[0-9a-f]{7,40}\\b"].join(""));
    const revm = new RegExp(["crates", "/revm/"].join(""));
    const found = [...files(new URL("src/", LCP)), ...files(new URL("profiles/", LCP)), ...files(new URL("vectors/", LCP)), ...files(new URL("test/", LCP)), ...files(DOCS)]
      .flatMap((f) => (commit.test(readFileSync(f, "utf8")) || revm.test(readFileSync(f, "utf8")) ? [f.split("/lcp/").pop()!] : []));
    expect(found).toEqual([]);
  });
});
