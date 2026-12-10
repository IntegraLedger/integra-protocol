// x402-exact-hedera.md, rule 15, and read-status rule 25: the transfer-executor's read makes no search, and read the
// named transaction id unconsumed from the Mirror Node's 404 for it. A replica of a balanced mirror that has not
// imported the transaction's block answers that 404 too, and the read, finding the mirror's latest consensus timestamp
// past the id's valid start plus 180 seconds, answered a transfer that had landed `failed`, `instrument-unused`.
//
// The named transaction is the first status row of x402-exact-hedera-transfer-executor.json, x402's example record, which
// settles; here its lookup is answered by a replica behind it, while the latest consensus timestamp is 100 seconds past
// the id's valid start plus 180 seconds.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { executorStatus, type HederaReader, type MirrorEntry } from "../src/hedera.js";
import { blockEndingAt, NO_WALK } from "./hedera-blocks.js";

const X = JSON.parse(readFileSync(new URL("../vectors/x402-exact-hedera-transfer-executor.json", import.meta.url), "utf8"));
const REF = X.status.reference as { transaction: string };
const ENTRIES = X.status.rows[0].entries as MirrorEntry[];
const ASKED = { act: "payment", finality: "consensus" } as const;
/** The named id's valid start, 1755500000, plus 180 seconds, plus 100 seconds. */
const LATEST = "1755500280.000000000";

/** A mirror answering the named id's lookup with `byId`, holding every record since the network began. */
function mirror(byId: MirrorEntry[] | null) {
  const asked: string[] = [];
  const reader: HederaReader = {
    network: "hedera:testnet",
    transactions: async (id) => {
      asked.push(`id ${id}`);
      return byId;
    },
    newestBlock: async () => blockEndingAt(LATEST),
    ...NO_WALK,
    oldest: async () => "archival",
    created: async () => [],
    newest: async () => [],
    accountTransactions: async () => {
      throw new Error("the executor's read makes no search");
    },
  };
  return { reader, asked };
}

it("the mirror holding the record: the named transaction settles", async () => {
  const m = mirror(ENTRIES);
  expect(await executorStatus(REF as never, m.reader, ASKED as never)).toMatchObject({ state: "settled", transaction: REF.transaction });
  expect(m.asked).toEqual([`id ${REF.transaction}`]);
});

// With no position the read states no absence it does not prove: `absence-unproven` (read-status rule 18); given one,
// below the transaction, `not-found`, the mirror holding records back to the valid start.
it("the lookup answered 404 by a replica behind the named transaction, past its valid start plus 180 s: no value read, never failed", async () => {
  const m = mirror(null);
  const a = await executorStatus(REF as never, m.reader, ASKED as never);
  expect(a.state).not.toBe("failed");
  expect(a).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  expect(m.asked).toEqual([`id ${REF.transaction}`]);
  const given = await executorStatus(REF as never, mirror(null).reader, { ...ASKED, after: "1755499000.000000000" } as never);
  expect(given).toEqual({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] });
});
