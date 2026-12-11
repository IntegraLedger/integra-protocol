// A reference whose position at issue names a block by a hash that is not in its ledger's spelling (read-status rule 4)
// is `unparseable`, with nothing read. Hedera, its stock session, Algorand and Cardano took any string, and EVM, Casper,
// Concordium and Aptos a hash in upper case, which no offer states (position-at-issue.json) and no node writes, so that
// a read that compares it with the ledger's would call the same block another. Each reference is its vectors' own.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactAptos } from "../src/aptos.js";
import { exactAvm } from "../src/avm.js";
import { exactCardano } from "../src/cardano.js";
import { exactCasper } from "../src/casper.js";
import { exactCcd } from "../src/ccd.js";
import { exactHedera, exactHederaExecutor } from "../src/hedera.js";
import { sessionHederaStock } from "../src/mpp.js";
import { exactEip3009 } from "../src/x402.js";

const of = (file: string) => JSON.parse(readFileSync(new URL(`../vectors/${file}.json`, import.meta.url), "utf8"));
const HEX = "5e".repeat(32);
const ROWS: [pairing: string, entry: object, ref: Record<string, unknown>, finality: unknown, stated: string, other: string][] = [
  ["x402/exact/eip155/eip3009", exactEip3009, of("position-at-issue").endToEnd.reference, "finalized", `0x${HEX}`, `0x${HEX.toUpperCase()}`],
  ["x402/exact/hedera", exactHedera, of("x402-exact-hedera").V2.expectReference, "consensus", `0x${HEX}`, HEX],
  ["x402/exact/hedera/transfer-executor", exactHederaExecutor, of("x402-exact-hedera-transfer-executor").status.reference, "consensus", `0x${HEX}`, HEX],
  [
    "mpp/session/hedera/stock",
    sessionHederaStock,
    { network: "hedera:testnet", transaction: `0x${HEX}`, escrow: `0x${"11".repeat(20)}`, channel: `0x${HEX}`, payee: `0x${"22".repeat(20)}` },
    "finalized",
    `0x${HEX}`,
    HEX,
  ],
  ["x402/exact/algorand", exactAvm, of("x402-exact-algorand").V3.expectReference, "final", "5X6T4HFNRCTB7MNWD6DVCARD7KKCUJCOKJCFLA5QFU5WDHZAOBEQ", "5x6t4hfnrctb7mnwd6dvcard7kkcujcokjcfla5qfu5wdhzaobeq"],
  ["x402/exact/cardano", exactCardano, of("x402-exact-cardano").V2.expectReference, 10n, HEX, `0x${HEX}`],
  ["x402/exact/casper", exactCasper, of("x402-exact-casper").C4.ref, "finalized", HEX, HEX.toUpperCase()],
  ["x402/exact/ccd", exactCcd, of("x402-exact-ccd").D5.ref, "finalized", HEX, HEX.toUpperCase()],
  ["x402/exact/aptos", exactAptos, of("x402-exact-aptos").V4.status[0].ref, "committed", `0x${HEX}`, `0x${HEX.toUpperCase()}`],
];

/** A reader on `network` whose every call fails, each named in `calls`. */
function failing(network: unknown, calls: string[]): object {
  return new Proxy(
    {},
    {
      get: (_t, name) =>
        name === "network"
          ? network
          : async () => {
              calls.push(String(name));
              throw new Error("transport");
            },
    },
  );
}

describe("a reference whose position at issue names its block by a hash out of the ledger's spelling", () => {
  it.each(ROWS)("%s: unparseable, with nothing read", async (_pairing, entry, ref, finality, stated, other) => {
    const status = (entry as { status: (ref: unknown, reader: unknown, query: unknown) => Promise<{ state: string; reason?: string }> }).status;
    const read = (hash: string, calls: string[]) => status({ ...ref, position: { number: 1n, hash } }, failing(ref["network"], calls), { act: "payment", finality });
    const made: string[] = [];
    expect((await read(stated, made)).reason).not.toBe("unparseable");
    expect(made.length).toBeGreaterThan(0);
    const none: string[] = [];
    expect(await read(other, none)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(none).toEqual([]);
  });
});
