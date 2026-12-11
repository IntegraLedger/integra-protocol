// x402/upto/xrpl's read of a channel the validated ledger shows, along the channel's thread: from the transaction that
// last modified the entry, back by each transaction's metadata to the create. The walk took a step that named another
// in its own ledger without placing it before itself, so metadata that names the transaction itself, or a cycle within
// one ledger, held the walk at one step: `pending`, `search-incomplete`, at the same position on every call, the fault
// never surfacing (read-status rule 19). Each step now lies before the step that named it, in an earlier ledger, or in
// the same ledger at a lower index (`TransactionIndex`), carried in the position as `seq`; a step that does not is
// `unparseable`, and a call that begins at it answers `unreadable`. The create is the vector file's (x402-upto-xrpl.json);
// the server is constructed.
import { readFileSync } from "node:fs";
import { encode } from "ripple-binary-codec";
import { describe, expect, it } from "vitest";
import { uptoXrpl } from "../src/x402-upto-xrpl.js";
import type { XrplCursor, XrplLanded, XrplReader, XrplStatus } from "../src/xrpl.js";
import { following } from "./fixtures/xrpl-position.js";
import { landed, txHash, xrplReader } from "./fixtures/xrpl-reader.js";

const U = JSON.parse(readFileSync(new URL("../vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
const row = (U.status.rows as { channel: string; entry: { account: string; destination: string; amount: string } }[])[0]!;
const CHANNEL = row.channel;
const CREATE = landed(U.status.blobs["create"] as string, { ledgerIndex: 990, index: 0, createdChannels: [CHANNEL] });

/** A PaymentChannelClaim the payee signs against the channel: a transaction that modifies its entry. */
const claim = (n: number): string =>
  encode({
    TransactionType: "PaymentChannelClaim",
    Account: row.entry.destination,
    Channel: CHANNEL,
    Balance: String(1000 * n),
    Fee: "12",
    Flags: 0,
    Sequence: 40 + n,
    SigningPubKey: `ED${"33".repeat(32)}`,
    TxnSignature: "44".repeat(64),
  } as never);

/** A claim at `ledger`, `index` in it, whose metadata names `before` as the step before it for the channel's entry. */
const step = (n: number, ledger: number, index: number | undefined, before: { hash: string; ledger: number }): XrplLanded =>
  landed(claim(n), {
    ledgerIndex: ledger,
    ...(index === undefined ? {} : { index }),
    modifiedChannels: [{ id: CHANNEL, previousTxn: before.hash, previousLedger: before.ledger }],
  });

/** A server answering `tx` for each of `thread`, and the entry naming `last` as the transaction that last modified it. */
function serverOf(thread: readonly XrplLanded[], last: XrplLanded): { reader: XrplReader; looked: string[] } {
  const looked: string[] = [];
  const reader = xrplReader({
    tx: async (h) => {
      looked.push(h);
      return thread.find((t) => t.hash === h) ?? { notFound: true, searchedAll: true };
    },
    channel: async (id) =>
      id === CHANNEL ? { ...row.entry, previousTxn: last.hash, previousLedger: last.ledgerIndex! } : { notFound: true, ledgerIndex: 1000 },
  });
  return { reader, looked };
}

/** Up to `calls` calls, each from the position the one before answered, until one answers no position. */
async function calls(reader: XrplReader, calls: number): Promise<XrplStatus[]> {
  const option = following(U.fixed.O, 950);
  const ref = await uptoXrpl.reference({ ...U.fixed.P, accepted: option, payload: { ...U.fixed.P.payload, channelId: CHANNEL } } as never, option);
  if ("refused" in ref) throw new Error(ref.code);
  const answers: XrplStatus[] = [];
  let search: XrplCursor | undefined;
  do {
    const a = await uptoXrpl.status(ref, reader, { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
    answers.push(a);
    search = a.state === "pending" ? a.search : undefined;
  } while (search !== undefined && answers.length < calls);
  return answers;
}

describe("x402/upto/xrpl: a channel's thread whose metadata names a step in the same ledger", () => {
  it("a claim whose metadata names itself: unreadable, unparseable, at the call that begins at it, never pending on every call", async () => {
    const self = claim(1);
    const looped = step(1, 995, 4, { hash: txHash(self), ledger: 995 });
    const { reader, looked } = serverOf([looped, CREATE], looped);
    expect(await calls(reader, 4)).toStrictEqual([{ state: "unreadable", reason: "unparseable", foreign: [] }]);
    expect(looked).toStrictEqual([txHash(self), txHash(self)]);
  });

  it("two claims in one ledger naming each other: the walk moves on, then the call that begins at the cycle is unreadable", async () => {
    // The entry's last modifier, A at index 5 of ledger 995, names B in 995; B at index 3 names A in 995 again.
    const a = claim(1);
    const b = claim(2);
    const A = step(1, 995, 5, { hash: txHash(b), ledger: 995 });
    const B = step(2, 995, 3, { hash: txHash(a), ledger: 995 });
    const { reader, looked } = serverOf([A, B, CREATE], A);
    expect(await calls(reader, 4)).toStrictEqual([{ state: "unreadable", reason: "unparseable", foreign: [] }]);
    expect(looked).toStrictEqual([txHash(a), txHash(b), txHash(a)]);
  });

  it("control: two claims in one ledger, each before the one that named it by its index: followed back to the create, settled", async () => {
    const first = step(1, 995, 2, { hash: CREATE.hash, ledger: 990 });
    const second = step(2, 995, 7, { hash: first.hash, ledger: 995 });
    const { reader, looked } = serverOf([second, first, CREATE], second);
    const [answer] = await calls(reader, 1);
    expect(answer).toMatchObject({ state: "settled", transaction: CREATE.hash, position: 990 });
    expect(looked).toStrictEqual([second.hash, first.hash, CREATE.hash]);
  });
});
