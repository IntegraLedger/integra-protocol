// An echoed `opaque` that is the object of its members, as `mppx` releases before 0.6.4 write it, is read as its
// base64url form is read (mpp-charge.md rule 11), by each pairing's `reference` as by its `bound`: given the challenge
// as issued, every MPP pairing with a `reference` gives a credential echoing `opaque` as that object the read keys it
// gives the same credential echoing the base64url string. Each credential is one an MPP vector file holds, as the
// seller holds it (`heldOf`), whose `reference` under its own challenge is not refused; for the four pairings whose
// `reference` takes none of those, one made of a file's members as that pairing's own test makes it.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FETCHED,
  MPP_BINDINGS,
  challengeBound,
  decodeCredential,
  issuedDigest,
  opaqueMembers,
  place,
  type MppChallenge,
  type MppCredential,
} from "../src/mpp.js";
import { credentialOf } from "../src/mpp-challenge.js";
import { H, challenge, heldOf, link, load } from "./mpp-fixtures.js";
import { rowsOf } from "./rows.js";

type Pairing = { id: string; reference?: (c: unknown, option: MppChallenge) => Promise<unknown> };
type Wire = MppCredential<MppChallenge & { id: string }>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCredential = (v: unknown): v is Wire =>
  isObj(v) && isObj(v["challenge"]) && typeof v["challenge"]["opaque"] === "string" && isObj(v["payload"]);

/** Every credential under `v` with its JSON Pointer; one held as `presented` beside `fetched` as the seller holds it. */
function credentials(v: unknown, at: string, out: [string, Wire][]): [string, Wire][] {
  if (!isObj(v) && !Array.isArray(v)) return out;
  if (isCredential(v)) out.push([at, v]);
  for (const [k, x] of Object.entries(v)) {
    if (k === "presented" && isObj(v) && v["fetched"] !== undefined && isCredential(x)) {
      out.push([`${at}/${k}`, heldOf(v as { presented: unknown; fetched: unknown }) as Wire]);
      continue;
    }
    credentials(x, `${at}/${k}`, out);
  }
  return out;
}

const DIR = new URL("../vectors/", import.meta.url);
const FROM_FILES = readdirSync(DIR)
  .filter((n) => n.startsWith("mpp-"))
  .flatMap((f) => credentials(JSON.parse(readFileSync(new URL(f, DIR), "utf8")), "", []).map(([at, c]) => [`${f}${at}`, c] as const));

// The four pairings whose `reference` takes no credential of the files' own: the EVM `transaction` and `hash` charges,
// whose files hold their wires and not a credential (mpp-charge.test.ts), and the Solana and Hedera stock sessions,
// whose files hold the opening's members (mpp-session-solana.test.ts, hedera-session.test.ts).
const TX = load("mpp-charge-evm-transaction.json");
const HS = load("mpp-charge-evm-hash.json");
const A = load("mpp-charge-evm-authorization.json");
const SOL = load("mpp-session-solana.json");
const SHS = load("mpp-session-hedera-solana-xrpl.json");
const evmPlaced = (place([challenge("evm", "charge", TX.fixed.R_ENoTypes)], H, link, challenge("evm", "charge", TX.fixed.R_ENoTypes), 0) as MppChallenge[])[0]!;
const MADE: (readonly [string, Wire])[] = [
  [
    "mpp-charge-evm-hash.json MV12, its hash under the transaction file's challenge without credentialTypes",
    { challenge: evmPlaced as MppChallenge & { id: string }, source: `did:pkh:eip155:84532:${A.fixed.payer}`, payload: { type: "hash", hash: HS.MV12.hash } },
  ],
  [
    "mpp-session-solana.json stock.credential, read from its landed wire",
    { ...SOL.stock.credential, [FETCHED]: { transaction: SOL.stock.landedWireBase64 } },
  ],
  [
    "mpp-session-hedera-solana-xrpl.json SS1's placed hedera challenge, opened by HS7's first transaction",
    {
      challenge: SHS.SS1.hedera.placed,
      payload: { action: "open", channelId: SHS.HS3.log.topics[1], txHash: SHS.HS7.rows[0].reference.transaction, cumulativeAmount: "0", signature: "0x22" },
    },
  ],
];

/** The credential with its echoed `opaque` the object of its members, its read (`FETCHED`) kept. */
function asObject(c: Wire): MppCredential {
  const members = opaqueMembers(c.challenge.opaque);
  if (members === undefined) throw new Error("an opaque that is not a map of strings");
  const out: MppCredential = { ...c, challenge: { ...c.challenge, opaque: members } };
  if (Object.hasOwn(c, FETCHED)) Object.assign(out, { [FETCHED]: (c as { [FETCHED]?: unknown })[FETCHED] });
  return out;
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}n` : x)));

describe("every MPP reference reads an echoed opaque that is the object of its members as its base64url", () => {
  const WITH_REFERENCE = rowsOf(
    (MPP_BINDINGS as unknown as Pairing[]).filter((b) => b.reference !== undefined),
    "MPP_BINDINGS, the pairings with a reference",
    { exact: 25 },
  );
  it("each pairing's reference of the object form is its reference of the base64url form", async () => {
    const read: [pairing: string, where: string, object: unknown, wire: unknown][] = [];
    for (const [where, c] of [...FROM_FILES, ...MADE]) {
      for (const pairing of WITH_REFERENCE) {
        const wire = await pairing.reference!(c, c.challenge);
        if (isObj(wire) && wire["refused"] === true) continue;
        read.push([pairing.id, where, json(await pairing.reference!(asObject(c), c.challenge)), json(wire)]);
      }
    }
    expect(read.filter(([, , object, wire]) => JSON.stringify(object) !== JSON.stringify(wire))).toEqual([]);
    expect([...new Set(read.map(([id]) => id))].sort()).toEqual(WITH_REFERENCE.map((b) => b.id).sort());
  });
});

// `MppEchoedChallenge` types `opaque` as the base64url string or a map of strings, and `opaqueMembers` reads an object
// as one only where each member is a string and its RFC 8785 text is at most 8 KiB. A credential whose echoed `opaque`
// is any other object is not an `MppCredential`: `decodeCredential` and `credentialOf` refuse it, with the code
// `challengeBound` gives the base64url of the same object, `mpp/opaque-malformed`, and `issuedDigest` refuses its
// challenge as it refuses any value that is not a challenge.
describe("an echoed opaque object that is not a map of strings of at most 8 KiB is no credential", () => {
  const B6 = load("mpp-charge-evm-authorization.json").buyer.rows.find((r: { name: string }) => r.name === "B6").input.presented as Wire;
  const field = (c: unknown) => `Payment ${Buffer.from(JSON.stringify(c), "utf8").toString("base64url")}`;
  const NOT_MEMBERS: [string, unknown][] = [
    ["a number", { a: 1 }],
    ["an object", { a: { b: "c" } }],
    ["null", { a: null }],
    ["a 20 KB map", { ...opaqueMembers(B6.challenge.opaque), a: "a".repeat(20_000) }],
  ];

  it.each(NOT_MEMBERS)("a member that is %s", async (_what, opaque) => {
    const c = { ...B6, challenge: { ...B6.challenge, opaque } };
    const wire = { ...B6, challenge: { ...B6.challenge, opaque: Buffer.from(JSON.stringify(opaque), "utf8").toString("base64url") } };
    expect(decodeCredential(field(c))).toEqual({ refused: true, code: "mpp/opaque-malformed" });
    expect(credentialOf(c)).toEqual({ refused: true, code: "mpp/opaque-malformed" });
    expect(challengeBound(wire, B6.challenge.id)).toEqual({ refused: true, code: "mpp/opaque-malformed" });
    expect(await issuedDigest(c.challenge as never)).toEqual({ refused: true, code: "mpp/challenge-malformed" });
  });
});
