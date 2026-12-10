// The Algorand read proves absence where the reference states a position, as the option it answers states it: it walks
// algod's blocks from the position to the head, each held to its round, its network and its transaction commitment (the
// profile x402-exact-algorand-note.md, rules 14 to 16; read-status rules 22, 24 and 25). Before, its only search was
// the payer's transactions on the Indexer, an index's listing that proves no absence, so a payment that never landed,
// an id consumed by a transaction that is not the act, and an id still payable each answered `pending`,
// `absence-unproven`, at every read: the seller held each such sale with no end. Each case below is read through one
// reader that serves both the Indexer's calls (the recorded answers of fixtures/avm-search-testnet.json) and algod's
// (the recorded blocks of vectors/algorand-blocks.json), so that the same case runs through the read before and after
// the walk.
//
// The payment presented is OBNAVMFO…, the payer's key-signed transfer whose note is H, valid from round 70043016 to
// 70043316, which landed in round 70043020. Each case edits what it names, and nothing else:
// - instrument-unused: the reference's id and H, each replaced (two fields), so that the id is one that never landed and
//   no act carries H; algod's head answered as 70043316, the window's last round, whose blocks are recorded.
// - instrument-consumed: the reference's H changed in one byte (one field), so that the id landed in round 70043020
//   carrying another H; algod's head answered as 70043023.
// - instrument-live: the endpoints answering as of round 70043019, before the payment landed: algod's head 70043019,
//   and the Indexer's lookup finding nothing at that round.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { avmStatus, type AvmIndexed, type AvmReader, type AvmRef } from "../src/avm.js";
import { PAYMENT, WINDOW, idOf, positionAt, show, testnetAnswer } from "./avm-blocks.js";

interface Indexed {
  id?: string;
  "confirmed-round": number;
  "tx-type": string;
  sender: string;
  "auth-addr"?: string;
  signature?: Partial<Record<"sig" | "multisig" | "logicsig" | "pqsig", unknown>>;
  note?: string;
  "asset-transfer-transaction"?: { "asset-id": number; receiver: string; amount: number; "close-to"?: string; "close-amount"?: number; sender?: string };
  "inner-txns"?: Indexed[];
}
interface Page {
  "current-round": number;
  "next-token"?: string;
  transactions: Indexed[];
}
const F = JSON.parse(readFileSync(new URL("./fixtures/avm-search-testnet.json", import.meta.url), "utf8")) as {
  payer: string;
  payment: string;
  calls: { request: string; answer: unknown }[];
};

function indexed(t: Indexed, root?: string): AvmIndexed {
  const id = root ?? t.id!;
  const s = t.signature ?? {};
  const x = t["asset-transfer-transaction"];
  return {
    id,
    confirmedRound: BigInt(t["confirmed-round"]),
    type: t["tx-type"],
    sender: t.sender,
    authAddr: t["auth-addr"] ?? null,
    signature: (["sig", "multisig", "logicsig", "pqsig"] as const).find((k) => s[k] !== undefined) ?? "none",
    note: Uint8Array.from(Buffer.from(t.note ?? "", "base64")),
    transfer:
      t["tx-type"] === "axfer" && x !== undefined
        ? {
            assetId: BigInt(x["asset-id"]),
            receiver: x.receiver,
            amount: BigInt(x.amount),
            closeTo: x["close-to"] ?? null,
            closeAmount: BigInt(x["close-amount"] ?? 0),
            assetSender: x.sender ?? null,
          }
        : null,
    inner: (t["inner-txns"] ?? []).map((i) => indexed(i, id)),
  };
}

const LOOKUP = F.calls.find((c) => c.request === `/v2/transactions?txid=${F.payment}`)!.answer as Page;
/**
 * One reader over the recorded Indexer and algod. The Indexer's lookup answers the recorded payment for its id, and
 * nothing for any other id, at `asOf` where given, else at the recorded round; the payer's pages are the recorded ones,
 * or, as of a round before the payment, none; the header at any round is held. algod's head is `head`, and each block
 * at or below it is the recorded one.
 */
function reader(head: bigint, asOf?: bigint): AvmReader & { blocks: () => number } {
  let blocks = 0;
  const current = asOf ?? BigInt(LOOKUP["current-round"]);
  const r = {
    network: PAYMENT.network,
    archival: true,
    async transaction(txid: string) {
      const t = asOf === undefined && txid === F.payment ? LOOKUP.transactions[0]! : undefined;
      return { currentRound: current, found: t === undefined ? null : indexed(t) };
    },
    async header() {
      return true;
    },
    async accountPage(account: string, q: { minRound: bigint; maxRound?: bigint; next?: string }) {
      expect(account).toBe(F.payer);
      if (asOf !== undefined) return { currentRound: asOf, transactions: [] };
      const search = new URLSearchParams({ "min-round": "70043020" });
      if (q.maxRound !== undefined) search.set("max-round", String(q.maxRound));
      if (q.next !== undefined) search.set("next", q.next);
      search.set("limit", "3");
      const request = `/v2/accounts/${F.payer}/transactions?${search}`;
      const page = F.calls.find((c) => c.request === request)?.answer as Page | undefined;
      if (page === undefined) throw new Error(`no recorded page: ${request}`);
      return {
        currentRound: BigInt(page["current-round"]),
        transactions: page.transactions.map((t) => indexed(t)),
        ...(page["next-token"] === undefined ? {} : { next: page["next-token"] }),
      };
    },
    async head() {
      return head;
    },
    async block(round: bigint) {
      blocks++;
      return round > head ? null : (testnetAnswer(round) ?? null);
    },
    blocks: () => blocks,
  };
  return r as unknown as AvmReader & { blocks: () => number };
}

/**
 * The read of `ref` stating the position at `after`, each call from the position the call before answered, until it
 * answers other than search-incomplete.
 */
async function readUntilDecided(ref: AvmRef, r: AvmReader, after: bigint) {
  let search: unknown;
  const stated: AvmRef = { ...ref, position: positionAt(after) };
  for (let call = 1; ; call++) {
    const a = await avmStatus(stated, r, { act: "payment", finality: "final", ...(search === undefined ? {} : { search }) } as never);
    if (a.state !== "pending" || a.reason !== "search-incomplete" || call > 10) return { answer: a, calls: call };
    search = a.search;
  }
}

const OTHER_H = "0xa0c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954" as AvmRef["h"];

it("a payment whose id never landed in its validity, no act carrying H: failed, instrument-unused, once its window is walked", async () => {
  const ref: AvmRef = { ...PAYMENT, txid: idOf("an id that never landed"), h: "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" as AvmRef["h"] };
  const r = reader(WINDOW.last);
  const { answer, calls } = await readUntilDecided(ref, r, 70043019n);
  console.log(`instrument-unused case: ${JSON.stringify(show({ state: answer.state, reason: "reason" in answer ? answer.reason : undefined, calls, blocks: r.blocks() }))}`);
  expect(show(answer)).toEqual({ state: "failed", reason: "instrument-unused", finality: "final", through: WINDOW.last.toString(), foreign: [] });
  // Every block of the window, from the first valid round, each once.
  expect(r.blocks()).toBe(Number(WINDOW.last - WINDOW.first + 1n));
});

it("a payment whose id landed carrying another H, no act carrying H: failed, instrument-consumed, naming it", async () => {
  const ref: AvmRef = { ...PAYMENT, h: OTHER_H };
  const r = reader(70043023n);
  const { answer } = await readUntilDecided(ref, r, 70043019n);
  console.log(`instrument-consumed case: ${JSON.stringify(show({ state: answer.state, reason: "reason" in answer ? answer.reason : undefined }))}`);
  expect(show(answer)).toMatchObject({
    state: "failed",
    reason: "instrument-consumed",
    transaction: PAYMENT.txid,
    position: "70043020",
    signer: PAYMENT.sender,
    authority: "sig",
    foreign: [],
  });
});

it("a payment not landed by the head, its validity not passed: pending, instrument-live, the walk read whole", async () => {
  const r = reader(70043019n, 70043019n);
  const { answer } = await readUntilDecided(PAYMENT, r, 70043015n);
  console.log(`instrument-live case: ${JSON.stringify(show({ state: answer.state, reason: "reason" in answer ? answer.reason : undefined }))}`);
  expect(show(answer)).toMatchObject({ state: "pending", reason: "instrument-live", foreign: [] });
});
