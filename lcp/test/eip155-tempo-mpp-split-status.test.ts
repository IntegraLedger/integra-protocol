// The Tempo split-memo charge's `status` (profile `mpp/charge/tempo/split-memo`, rules 9 to 12; `read-status`) on a
// constructed ledger (test/eip155-tempo-mpp-ledger.ts). The transactions on it are stock `mppx` 0.22.10's, signed through
// the vectors' oracle (test/eip155-tempo-mpp-split-oracle.ts) with Anvil's published development keys: #0 the payer, #1
// another account, #2 the payee, under a challenge lcp's `advertise` placed. Their receipts carry the logs a TIP-20
// `transferWithMemo` call emits, `Transfer` and `TransferWithMemo`, written here. One test for each rule of the read as
// the pairing's `status` states it: the search for H, the act's own instrument and the payment presented, what moved and
// who signed it, and a reverted transaction of the payer's own.
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmCursor, type EvmLog } from "../src/evm.js";
import type { TempoSearchReader } from "../src/tempo.js";
import { tempoSplitMemo, tempoSplitMemoPush, type TempoSplitQuery, type TempoSplitRef } from "../src/mpp-tempo.js";
import { RECEIVE_POLICY_GUARD, TRANSFER_WITH_MEMO_TOPIC } from "../src/tempo.js";
import { NONCE_PRECOMPILE, TRANSFER_BLOCKED_TOPIC } from "../src/internal/tempo-nonce.js";
import { TRANSFER_TOPIC } from "../src/internal/evm.js";
import { concat, fromRlp, keccak256, recoverAddress, toHex, toRlp } from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import { ledgerHash, txHashOf, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { coSigned, FEE_PAYER_KEY, tempoLedgerReader as ledgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, viemRead, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";

/** Anvil's development keys #1 and #2, published by Foundry, beside #0 (`DEV_KEY`). */
const OTHER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const PAYEE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const PAYER = privateKeyToAccount(DEV_KEY).address;
const OTHER = privateKeyToAccount(OTHER_KEY).address;
const PAYEE = privateKeyToAccount(PAYEE_KEY).address;
const lower = (a: string): Hex => a.toLowerCase() as Hex;
/** pathUSD, Tempo's TIP-20 at its fixed address, and another TIP-20 address. */
const CURRENCY = "0x20c0000000000000000000000000000000000000" as const;
const OTHER_TOKEN = "0x20c0000000000000000000000000000000000001" as const;
const NETWORK = "eip155:42431";
const LINK = "https://seller.example/atr";

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;

/** A Tempo charge challenge to the payee, as lcp's `advertise` places it for the form `mode` names, sponsored or not. */
function placed(mode: "pull" | "push", feePayer = false): { offer: WireChallenge; placed: WireChallenge } {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "charge",
    expires: "2026-09-21T14:18:20Z",
    request: b64({ amount: "10000", currency: CURRENCY, recipient: PAYEE, methodDetails: { chainId: 42431, feePayer, supportedModes: [mode] } }),
  } as WireChallenge;
  const codec = mode === "pull" ? tempoSplitMemo : tempoSplitMemoPush;
  const out = codec.advertise([offer] as never, H as never, LINK, offer as never, 0);
  if (!Array.isArray(out)) throw new Error(`advertise refused: ${JSON.stringify(out)}`);
  return { offer, placed: out[0] as unknown as WireChallenge };
}

/** The pull form: a signed transaction, signed with `key` at `now`, under the placed challenge, and its credential. */
async function pulled(key: Hex = DEV_KEY, now = NOW): Promise<{ raw: Hex; credential: unknown }> {
  const paid = await mppxPays(placed("pull").placed, "pull", now, key);
  return { raw: paid.credential.payload["signature"] as Hex, credential: paid.credential };
}

/** The logs one `transferWithMemo` call of `token` emits: `Transfer`, then `TransferWithMemo` where it has a memo. */
function transferLogs(token: Hex, from: string, to: string, amount: bigint, memo?: Hex): EvmLog[] {
  const logs: EvmLog[] = [{ address: token, topics: [TRANSFER_TOPIC, word(from), word(to)], data: uint(amount) }];
  if (memo !== undefined) logs.push({ address: token, topics: [TRANSFER_WITH_MEMO_TOPIC, word(from), word(to), memo], data: uint(amount) });
  return logs;
}

/** The logs the stock client's transaction emits on success: the primary with its attribution memo, then H's split. */
function paidLogs(raw: Hex, to: string = PAYEE): EvmLog[] {
  const primary = viemRead(raw).calls[0]!.data;
  const attribution = `0x${primary.slice(2 + 8 + 64 + 64)}` as Hex;
  return [...transferLogs(CURRENCY, PAYER, to, 9999n, attribution), ...transferLogs(CURRENCY, PAYER, to, 1n, H)];
}

/** A transaction on the ledger, named, as a node names it, by keccak256 of its signed bytes `raw`. */
function tx(name: string, block: bigint, raw: Hex, logs: readonly EvmLog[], from: Hex = PAYER, status: 0 | 1 = 1): LedgerTx {
  return { hash: ledgerHash(name, raw), block, status, from, to: CURRENCY, input: "0x", logs, raw };
}

function ledger(txs: readonly LedgerTx[], heads = { latest: 30n, safe: 30n, finalized: 30n }, logRange?: bigint): LedgerSpec {
  return { network: NETWORK, heads, txs, ...(logRange === undefined ? {} : { logRange }) };
}

const query = (extra: Partial<TempoSplitQuery> = {}): TempoSplitQuery => ({ act: "payment", finality: "finalized", ...extra });

async function pullRef(credential: unknown): Promise<TempoSplitRef> {
  const ref = await tempoSplitMemo.reference(credential as never, placed("pull").placed as never);
  if ("refused" in ref) throw new Error(`reference refused: ${ref.code}`);
  return ref;
}

describe("mpp/charge/tempo/split-memo status on a constructed ledger", () => {
  it("rule 1, the search: currency's TransferWithMemo by payer and H and the guard's TransferBlocked of currency, each filter naming its contract, paged from the caller's position, the position returned", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const heads = { latest: 200_000n, safe: 200_000n, finalized: 200_000n };
    const empty = ledger([], heads, 6_000n);
    const inner = ledgerReader(empty);
    const filters: { address?: Hex; topics: readonly (Hex | null)[]; fromBlock: bigint; toBlock: bigint }[] = [];
    const reader: TempoSearchReader = { ...inner, logs: async (f) => (filters.push(f), inner.logs(f)) };

    // Pages of 10,000 blocks, halved where the endpoint refuses one; at most 8 pages a call, the position reached returned,
    // the value read unconsumed at both heads (instrument-live, answered before search-incomplete).
    // Each page reads currency's TransferWithMemo by payer and H, and the guard's TransferBlocked by currency as the held
    // transfer's token: every filter names its contract, as an endpoint that refuses a filter naming none requires.
    expect(await tempoSplitMemo.status(ref, reader, query())).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: true, search: { block: 40_000n, span: 5_000n }, foreign: [] });
    expect([filters[0]!.fromBlock, filters[0]!.toBlock, filters[1]!.fromBlock, filters[1]!.toBlock]).toEqual([0n, 9_999n, 0n, 4_999n]);
    expect(new Set(filters.map((f) => JSON.stringify([f.address, f.topics])))).toEqual(
      new Set([
        JSON.stringify([CURRENCY, [TRANSFER_WITH_MEMO_TOPIC, word(PAYER), null, H]]),
        JSON.stringify([RECEIVE_POLICY_GUARD, [TRANSFER_BLOCKED_TOPIC, word(CURRENCY)]]),
      ]),
    );
    // The span the endpoint answered rides in the position: the next call asks twice it first.
    expect(await tempoSplitMemo.status(ref, reader, query({ search: { block: 40_000n, span: 5_000n } }))).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: true, search: { block: 80_000n, span: 5_000n }, foreign: [] });

    // The search finds the payment from the position given.
    const spec = ledger([tx("pay", 170_000n, pay.raw, paidLogs(pay.raw))], heads, 6_000n);
    const settled = await tempoSplitMemo.status(ref, ledgerReader(spec), query({ search: { block: 160_000n } }));
    expect(settled).toMatchObject({ state: "settled", transaction: keccak256(pay.raw), position: 170_000n, finality: "finalized", presented: "yes", foreign: [] });

    // A range the endpoint refuses at one block is unreadable, transport; with nothing landed, the search read whole with
    // no position given is absence-unproven where the read holds no value (a push whose transaction the endpoint does not
    // return), never not-found (read-status rule 18), and the value unconsumed, its validity not passed, is
    // instrument-live; each read whole to the head gives the block after the final head, from which the next call reads on.
    expect(await tempoSplitMemo.status(ref, ledgerReader({ ...spec, logRange: 0n }), query())).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(await tempoSplitMemo.status(ref, ledgerReader(ledger([])), query())).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: false, search: { block: 31n }, foreign: [] });
    const unnamed = { ...ref, named: txHashOf("gone") };
    expect(await tempoSplitMemoPush.status(unnamed, ledgerReader(ledger([])), query())).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { block: 31n }, foreign: [] });
  });

  it("rule 10, the search's pages: a range refused at one block is transport", async () => {
    const ref = await pullRef((await pulled()).credential);
    const refused = ledgerReader({ ...ledger([]), fault: { method: "logs", error: new ReaderError("too-large", "range refused") } });
    expect(await tempoSplitMemo.status(ref, refused, query())).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("rule 10, the search's pages: a page holding an entry that is no log is unparseable", async () => {
    const ref = await pullRef((await pulled()).credential);
    const inner = ledgerReader(ledger([]));
    const malformed: TempoSearchReader = { ...inner, logs: async () => [{ address: RECEIVE_POLICY_GUARD, topics: [TRANSFER_BLOCKED_TOPIC], data: "0x" }] as never };
    expect(await tempoSplitMemo.status(ref, malformed, query())).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("rule 2, the act under any nonce: the presented transaction on pull, the named one on push, and the payer's act under another nonce, presented no", async () => {
    const pay = await pulled();
    const again = await pulled(DEV_KEY, NOW + 30);
    const ref = await pullRef(pay.credential);
    const againRef = await pullRef(again.credential);
    expect(againRef.signed).not.toBe(ref.signed);

    // The landed transaction whose sender-signed fields are the presented ones is the payment presented.
    const own = ledger([tx("pay", 20n, pay.raw, paidLogs(pay.raw))]);
    expect(await tempoSplitMemo.status(ref, ledgerReader(own), query())).toMatchObject({ state: "settled", transaction: keccak256(pay.raw), presented: "yes" });

    // An act of the payer that meets every test under another nonce is the act all the same (read-status rules 7 and 15):
    // where the payment presented never landed, the read settles on it, presented no.
    const retry = ledger([tx("again", 10n, again.raw, paidLogs(again.raw))]);
    expect(await tempoSplitMemo.status(ref, ledgerReader(retry), query())).toMatchObject({ state: "settled", transaction: keccak256(again.raw), presented: "no", foreign: [] });
    // Beside the payment presented, though it landed first, the read settles on the payment presented by rule 15's one
    // order, and names the other in no answer.
    const both = ledger([tx("again", 10n, again.raw, paidLogs(again.raw)), tx("pay", 20n, pay.raw, paidLogs(pay.raw))]);
    expect(await tempoSplitMemo.status(ref, ledgerReader(both), query())).toMatchObject({ state: "settled", transaction: keccak256(pay.raw), presented: "yes", foreign: [] });

    // Given by its reference, that act is never settled on, and is a foreign item, given.
    const given = await tempoSplitMemo.status(ref, ledgerReader(both), query({ others: [{ ref: againRef }] }));
    expect(given).toMatchObject({ state: "settled", transaction: keccak256(pay.raw), presented: "yes" });
    expect(given.foreign.map((f) => [f.transaction, f.reason])).toEqual([[keccak256(again.raw), "given"]]);

    // On push, the transaction the credential names, read by fetchPresented from the same ledger.
    const push = placed("push");
    const paid = await mppxPays(push.placed, "push", NOW);
    const named = paid.credential.payload["hash"] as Hex;
    const pushLedger = ledger([{ ...tx("pushed", 20n, paid.sent!, paidLogs(paid.sent!)), hash: named }]);
    const landed = await tempoSplitMemoPush.fetchPresented(paid.credential as never, ledgerReader(pushLedger));
    expect(landed).not.toHaveProperty("refused");
    const pushRef = await tempoSplitMemoPush.reference(landed as never, push.placed as never);
    expect(pushRef).toMatchObject({ payer: lower(PAYER), payee: lower(PAYEE), named });
    expect(await tempoSplitMemoPush.status(pushRef as TempoSplitRef, ledgerReader(pushLedger), query())).toMatchObject({
      state: "settled",
      transaction: named,
      presented: "yes",
    });
    // The push form's read beside the payer's act under another nonce, landed first: settled on the transaction the
    // credential names, the act the read settles on where it finds more than one (read-status rule 15), the other named
    // in no answer.
    const pushBoth = ledger([tx("again", 10n, again.raw, paidLogs(again.raw)), ...pushLedger.txs]);
    expect(await tempoSplitMemoPush.status(pushRef as TempoSplitRef, ledgerReader(pushBoth), query())).toMatchObject({
      state: "settled",
      transaction: named,
      presented: "yes",
      foreign: [],
    });
  });

  it("rule 2, a sponsored pull lands as the 0x76 its fee payer co-signed, never as the 0x78 envelope the credential carries: read by that transaction's own hash, the payment presented", async () => {
    const challenge = placed("pull", true).placed;
    const paid = await mppxPays(challenge, "pull", NOW);
    const envelope = paid.credential.payload["signature"] as Hex;
    expect(envelope.slice(0, 4)).toBe("0x78");
    const ref = await tempoSplitMemo.reference(paid.credential as never, challenge as never);
    if ("refused" in ref) throw new Error(`reference refused: ${ref.code}`);
    // What a chain holds: the 0x76 envelope whose item 11 is the fee payer's [v, r, s] over Tempo's
    // fee_payer_signature_hash, keccak256 of 0x78 and the fields with the fee token and the sender's address in item 11
    // (tempoxyz/tempo tempo/v1.19.3 crates/primitives/src/transaction/tempo_transaction.rs:409-432), recovered here from
    // that encoding, written with viem's RLP alone.
    const landed = await coSigned(envelope, CURRENCY);
    expect(landed.slice(0, 4)).toBe("0x76");
    const items = fromRlp(`0x${landed.slice(4)}` as Hex) as unknown as (Hex | Hex[])[];
    const [v, r, s] = items[11] as Hex[];
    const signedByFeePayer = keccak256(concat(["0x78", toRlp([...items.slice(0, 11), lower(PAYER), items[12]!] as never)]));
    expect(items[10]).toBe(CURRENCY);
    expect(await recoverAddress({ hash: signedByFeePayer, signature: { r: r!, s: s!, yParity: v === "0x" ? 0 : Number(v) } })).toBe(privateKeyToAccount(FEE_PAYER_KEY).address);
    // The read settles on it by its own hash, which the payer never saw: what the payer signed, the expiring nonce's
    // value among it, is the envelope's.
    expect(keccak256(landed)).not.toBe(keccak256(envelope));
    const answer = await tempoSplitMemo.status(ref, ledgerReader(ledger([tx("pay", 20n, landed, paidLogs(landed))])), query());
    expect(answer).toMatchObject({ state: "settled", transaction: keccak256(landed), position: 20n, presented: "yes", foreign: [] });
    // A ledger holding the envelope, which no chain holds, is refused.
    expect(() => ledgerReader(ledger([tx("pay", 20n, envelope, paidLogs(envelope))]))).toThrow(/0x78 envelope/);
  });

  it("rule 3, what moved and who signed: every transfer from the payer with its place, the payee's account, and the foreign items", async () => {
    const pay = await pulled();
    const elsewhere = await pulled(DEV_KEY, NOW + 30);
    const spender = await pulled(OTHER_KEY);
    const payee = await pulled(PAYEE_KEY);
    const ref = await pullRef(pay.credential);
    const spec = ledger([
      tx("elsewhere", 12n, elsewhere.raw, paidLogs(elsewhere.raw, OTHER)),
      tx("spender", 14n, spender.raw, transferLogs(CURRENCY, PAYER, OTHER, 1n, H), OTHER),
      tx("payee", 16n, payee.raw, transferLogs(CURRENCY, PAYER, PAYEE, 1n, H), PAYEE),
      tx("pay", 20n, pay.raw, paidLogs(pay.raw)),
    ]);
    const answer = await tempoSplitMemo.status(ref, ledgerReader(spec), query());
    const moved = (raw: Hex, to: string, places: readonly [number, string][]) =>
      places.map(([place, amount]) => ({ asset: CURRENCY, to: lower(to), amount, transaction: keccak256(raw), place }));
    expect(answer).toEqual({
      state: "settled",
      transaction: keccak256(pay.raw),
      position: 20n,
      finality: "finalized",
      moved: moved(pay.raw, PAYEE, [[0, "9999"], [2, "1"]]),
      signer: lower(PAYER),
      presented: "yes",
      foreign: [
        { transaction: keccak256(elsewhere.raw), position: 12n, signer: lower(PAYER), moved: moved(elsewhere.raw, OTHER, [[0, "9999"], [2, "1"]]), reason: "other-account" },
        { transaction: keccak256(spender.raw), position: 14n, signer: lower(OTHER), moved: moved(spender.raw, OTHER, [[0, "1"]]), reason: "other-signer" },
        { transaction: keccak256(payee.raw), position: 16n, signer: lower(PAYEE), moved: moved(payee.raw, PAYEE, [[0, "1"]]), reason: "payee-signed" },
      ],
    });

    // A transfer to the payee's account pays, whatever its token and amount, zero included.
    const zero = ledger([tx("pay", 20n, pay.raw, [...transferLogs(OTHER_TOKEN, PAYER, PAYEE, 0n), ...transferLogs(CURRENCY, PAYER, OTHER, 1n, H)])]);
    expect(await tempoSplitMemo.status(ref, ledgerReader(zero), query())).toMatchObject({
      state: "settled",
      moved: [
        { asset: OTHER_TOKEN, to: lower(PAYEE), amount: "0", place: 0 },
        { asset: CURRENCY, to: lower(OTHER), amount: "1", place: 1 },
      ],
    });
  });

  it("rule 4, a reverted transaction of the payer's own: at the final mark, its search proving no absence, absence-unproven; below it pending, below-mark", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const landed = { ...ref, transaction: keccak256(pay.raw) };
    const reverted = [tx("pay", 20n, pay.raw, [], PAYER, 0)];
    // The search for H is a log listing, which proves no absence (rule 10; read-status rule 25): where the reverted act
    // would answer transaction-failed, the read answers absence-unproven, from the position its search reached.
    expect(await tempoSplitMemo.status(landed, ledgerReader(ledger(reverted)), query())).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { block: 31n, found: keccak256(pay.raw) },
      foreign: [],
    });
    // Above the finalized block, the same facts answer pending, below-mark, naming it at the latest head; the next call
    // reads again from the block after the final head, where it lies.
    expect(await tempoSplitMemo.status(landed, ledgerReader(ledger(reverted, { latest: 30n, safe: 15n, finalized: 15n })), query())).toEqual({
      state: "pending",
      reason: "below-mark",
      rangeLeft: false,
      transaction: keccak256(pay.raw),
      position: 20n,
      finality: "latest",
      moved: [],
      signer: lower(PAYER),
      search: { block: 16n },
      foreign: [],
    });
  });

  it("rule 5, a value read below the latest head that the endpoint fails, though it serves the block headers: history-gap", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const base = ledgerReader(ledger([], { latest: 40n, safe: 30n, finalized: 30n }));
    // An endpoint that prunes state: a storage read below its latest block fails with the node's own error.
    const pruned = { ...base, storageAt: async (a: Hex, slot: Hex, block: bigint) => (block < 40n ? Promise.reject(new Error("missing trie node")) : base.storageAt(a, slot, block)) };
    expect(await tempoSplitMemo.status(ref, pruned, query())).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("rule 5, the value by its nonce key: the expiring nonce's slot read at both heads, and a consumer the search did not meet found from the head down", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    expect(ref.nonce.key).toBe(((1n << 256n) - 1n).toString());
    const heads = { latest: 200_000n, safe: 200_000n, finalized: 200_000n };
    // The search has not reached the payment (8 pages a call), though the value reads consumed: no state is read to find
    // its consumer while the search has range left, and the payment is found by the pages.
    const reader = ledgerReader(ledger([tx("pay", 170_000n, pay.raw, paidLogs(pay.raw))], heads, 6_000n));
    expect(await tempoSplitMemo.status(ref, reader, query())).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 40_000n, span: 5_000n }, foreign: [] });
    expect(reader.calls).not.toContain("blockTransactions");
    expect(await tempoSplitMemo.status(ref, reader, query({ search: { block: 160_000n, span: 5_000n } }))).toMatchObject({ state: "settled", transaction: keccak256(pay.raw), position: 170_000n });
    // A reverted payment logs nothing the search meets: read whole to the head, the block that consumed the value is found
    // from the head down, and its transaction read whole is the act's own, failed; the search proving no absence, the
    // answer is absence-unproven where it would be transaction-failed (rule 10; read-status rule 25).
    const reverted = ledgerReader(ledger([tx("pay", 20n, pay.raw, [], PAYER, 0)]));
    expect(await tempoSplitMemo.status(ref, reverted, query())).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { block: 31n, found: keccak256(pay.raw) }, foreign: [] });
    expect(reverted.calls).toContain("blockTransactions");
    // A value read consumed whose transaction no block lists is never failed and never not-found.
    const value = { sender: lower(PAYER), key: BigInt(ref.nonce.key), nonce: BigInt(ref.nonce.value), signed: ref.signed, validBefore: BigInt(ref.validBefore!) };
    const lost = ledgerReader({ ...ledger([]), consumed: [{ value, from: 10n }] });
    // The walk closed on block 10, the first consumed, and read its transactions, none: its position is carried.
    expect(await tempoSplitMemo.status(ref, lost, query())).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: 31n, walk: { of: "nonce", consumed: 10n, unconsumed: 9n } },
      foreign: [],
    });
  });

  it("rule 10, a read that fails while finding the value's consumer from the head down, the search read whole: the walk kept, and unreadable by its reason at the call that resumes it there (read-status rule 19)", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    // A reverted payment, which logs nothing the search meets: its consumer is looked for from the head down.
    const base = ledgerReader(ledger([tx("pay", 20n, pay.raw, [], PAYER, 0)]));
    for (const [error, reason] of [[new ReaderError("history", "state pruned"), "history-gap"], [new ReaderError("transport", "connection reset"), "transport"]] as const) {
      const reader = { ...base, storageAt: async (a: Hex, slot: Hex, block: bigint) => (block < 30n ? Promise.reject(error) : base.storageAt(a, slot, block)) };
      // The walk begins at the head, block 30, where the value reads consumed, and its first read below fails: the walk
      // is begun, `pending`, its position carried; the call that resumes it there fails where it began.
      const first = await tempoSplitMemo.status(ref, reader, query());
      expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 31n, walk: { of: "nonce", consumed: 30n } }, foreign: [] });
      expect(await tempoSplitMemo.status(ref, reader, query({ search: (first as unknown as { search: EvmCursor }).search }))).toEqual({ state: "unreadable", reason, foreign: [] });
    }
  });

  it("rule 6, a transfer the payee's receive policy held: found by the guard's TransferBlocked, moved to the guard", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const receipt = (originator: string, memo: Hex): Hex =>
      `0x${[1n, BigInt(CURRENCY), 0n, BigInt(originator), BigInt(PAYEE), 5n, 7n, 1n, 0n].map((n) => n.toString(16).padStart(64, "0")).join("")}${memo.slice(2)}`;
    const blocked = (originator: string, memo: Hex): EvmLog => ({
      address: RECEIVE_POLICY_GUARD,
      topics: [TRANSFER_BLOCKED_TOPIC, word(CURRENCY), word(PAYEE), uint(7n)],
      data: `0x${uint(1n).slice(2)}${uint(1n).slice(2)}${uint(96n).slice(2)}${uint(320n).slice(2)}${receipt(originator, memo).slice(2)}` as Hex,
    });
    const logs = [...transferLogs(CURRENCY, PAYER, PAYEE, 9999n), ...transferLogs(CURRENCY, PAYER, RECEIVE_POLICY_GUARD, 1n), blocked(PAYER, H)];
    const spec = ledger([tx("pay", 20n, pay.raw, logs)]);
    // The held split carries H by its receipt; the primary still reached the payee, so the act pays.
    expect(await tempoSplitMemo.status(ref, ledgerReader(spec), query())).toMatchObject({ state: "settled", transaction: keccak256(pay.raw) });
    // Every transfer held: the payer's own transaction moved its value to the guard, another account, and consumed the
    // value: instrument-consumed, but for the search, which proves no absence (rule 10; read-status rule 25), so the read
    // answers absence-unproven and names that transaction a foreign item, other-account.
    const held = ledger([tx("pay", 20n, pay.raw, [...transferLogs(CURRENCY, PAYER, RECEIVE_POLICY_GUARD, 10000n), blocked(PAYER, H)])]);
    const heldAnswer = await tempoSplitMemo.status(ref, ledgerReader(held), query());
    expect(heldAnswer).toMatchObject({ state: "pending", reason: "absence-unproven", search: { block: 31n } });
    expect(heldAnswer.foreign).toMatchObject([
      { transaction: keccak256(pay.raw), reason: "other-account", moved: [{ asset: CURRENCY, to: RECEIVE_POLICY_GUARD, amount: "10000", place: 0 }] },
    ]);
    // An agreement so held is the payer's signed act carrying H, held to no account.
    expect(await tempoSplitMemo.status(ref, ledgerReader(held), query({ act: "agreement" }))).toMatchObject({ state: "settled", transaction: keccak256(pay.raw) });
    // A receipt the read cannot decode is named, and the search reads on past it: its position carries it.
    const odd = { ...blocked(OTHER, H), data: uint(1n) };
    const other = await pulled(OTHER_KEY);
    const undecodable = ledger([tx("odd", 12n, other.raw, [odd], OTHER)]);
    expect(await tempoSplitMemo.status(ref, ledgerReader(undecodable), query())).toEqual({
      state: "pending",
      reason: "instrument-live",
      rangeLeft: false,
      search: { block: 31n, undecoded: [keccak256(other.raw)] },
      foreign: [],
    });
  });

  it("rule 7, the lapse: the value read at the last block below validBefore; unconsumed there, with the search whole, absence-unproven", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const vb = BigInt(ref.validBefore!);
    // One block a second, block b at NOW + b: the last block below validBefore is vb - NOW - 1.
    const timed = (txs: readonly LedgerTx[]): LedgerSpec => ({ ...ledger(txs, { latest: 100n, safe: 100n, finalized: 100n }), timestamp: (b) => BigInt(NOW) + b });
    const reader = ledgerReader(timed([]));
    // The search for H is a log listing, which proves no absence (rule 10; read-status rule 25): where the lapse would
    // answer instrument-unused, the read answers absence-unproven.
    expect(await tempoSplitMemo.status(ref, reader, query())).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { block: 101n }, foreign: [] });
    expect(reader.calls).toContain("storageAt");
    // Landed below validBefore: settled.
    const at = vb - BigInt(NOW) - 1n;
    expect(await tempoSplitMemo.status(ref, ledgerReader(timed([tx("pay", at, pay.raw, paidLogs(pay.raw))])), query())).toMatchObject({ state: "settled" });
    // A validBefore passed at the latest head alone, its finalized block below it: below-mark.
    const above = { ...timed([]), heads: { latest: 100n, safe: 5n, finalized: 5n } };
    expect(await tempoSplitMemo.status(ref, ledgerReader(above), query())).toEqual({ state: "pending", reason: "below-mark", rangeLeft: false, search: { block: 6n }, foreign: [] });
    // Any finality but finalized is unparseable: Tempo has one mark.
    expect(await tempoSplitMemo.status(ref, ledgerReader(timed([])), query({ finality: "latest" }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

describe("mpp/charge/tempo/split-memo status: whatever ends the search keeps what it read, and a read that ends it where the call began is unreadable by its reason (read-status rule 19)", () => {
  it("an act found on an early page answers as found though the receipt of a transaction met after it is refused", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const other = await pulled(OTHER_KEY);
    // The copy logs a TransferWithMemo naming the payer as sender, so the search meets it after the act.
    const copyLogs = [{ address: CURRENCY, topics: [TRANSFER_WITH_MEMO_TOPIC, word(PAYER), word(PAYEE), H], data: uint(1n) }] as EvmLog[];
    const spec = ledger([tx("pay", 20n, pay.raw, paidLogs(pay.raw)), tx("copy", 25n, other.raw, copyLogs, OTHER)]);
    const inner = ledgerReader(spec);
    const reader: TempoSearchReader = {
      ...inner,
      receipt: async (h: Hex) => (h === keccak256(other.raw) ? Promise.reject(new ReaderError("transport", "rate limited")) : inner.receipt(h)),
    };
    expect(await tempoSplitMemo.status(ref, reader, query())).toMatchObject({ state: "settled", transaction: keccak256(pay.raw), position: 20n });
  });

  it("a receipt refused after the search read its pages holds the search at that transaction's block", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const other = await pulled(OTHER_KEY);
    const copyLogs = [{ address: CURRENCY, topics: [TRANSFER_WITH_MEMO_TOPIC, word(PAYER), word(PAYEE), H], data: uint(1n) }] as EvmLog[];
    // The value reads consumed, by a transaction the ledger does not hold, so the answer turns on the search.
    const value = { sender: lower(PAYER), key: BigInt(ref.nonce.key), nonce: BigInt(ref.nonce.value), signed: ref.signed, validBefore: BigInt(ref.validBefore!) };
    const inner = ledgerReader({ ...ledger([tx("copy", 25n, other.raw, copyLogs, OTHER)]), consumed: [{ value, from: 10n }] });
    const reader: TempoSearchReader = {
      ...inner,
      receipt: async (h: Hex) => (h === keccak256(other.raw) ? Promise.reject(new ReaderError("transport", "rate limited")) : inner.receipt(h)),
    };
    expect(await tempoSplitMemo.status(ref, reader, query())).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 25n }, foreign: [] });
  });

  it("a read that fails while finding the value's consumer keeps the walk, and is unreadable by its reason at every call that resumes it there", async () => {
    // The endpoint keeps no state below block 30, the final head, on every call. The first call begins the walk at the
    // head and its first read below fails: `pending`, the walk's position carried. The next resumes it there and fails
    // where it began, as every later call would (read-status rule 19).
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const base = ledgerReader(ledger([tx("pay", 20n, pay.raw, [], PAYER, 0)], { latest: 35n, safe: 30n, finalized: 30n }));
    const reader = { ...base, storageAt: async (a: Hex, slot: Hex, block: bigint) => (block < 30n ? Promise.reject(new ReaderError("history", "state pruned")) : base.storageAt(a, slot, block)) };
    const walk = { of: "nonce" as const, consumed: 30n };
    expect(await tempoSplitMemo.status(ref, reader, query())).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 31n, walk }, foreign: [] });
    expect(await tempoSplitMemo.status(ref, reader, query({ search: { block: 31n, walk } }))).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("a transaction the caller gives that the read cannot decode ends the search where the call began, never dropped: unparseable", async () => {
    // The caller gives another account's transaction whose receipt holds a `Transfer` from the payer that is not of the
    // event's form. The read skipped it, naming nothing, and with the value lapsed unconsumed and the search read whole
    // answered failed, instrument-unused, on every call. Its lookup, by the hash the reference names, is made before the
    // search and moves it nowhere (read-status rule 19).
    const other = await pulled(OTHER_KEY);
    const ref = { ...(await pullRef((await pulled()).credential)), transaction: keccak256(other.raw) };
    const odd: EvmLog = { address: CURRENCY, topics: [TRANSFER_TOPIC, word(PAYER), word(PAYEE)], data: "0x01" };
    const heads = { latest: 100n, safe: 100n, finalized: 100n };
    const reader = ledgerReader({ ...ledger([tx("odd", 12n, other.raw, [odd], OTHER)], heads), timestamp: (b) => BigInt(NOW) + b });
    expect(await tempoSplitMemo.status(ref, reader, query())).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(await tempoSplitMemo.status(ref, reader, query({ search: { block: 101n } }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("a search resumed past the transaction that took the value answers from it, on an endpoint that keeps no state below its head", async () => {
    const pay = await pulled();
    const ref = await pullRef(pay.credential);
    const heads = { latest: 60_000n, safe: 60_000n, finalized: 60_000n };
    // Every transfer held: the payer's own transaction moved its value to the guard, another account, at block 20.
    const receipt = `0x${[1n, BigInt(CURRENCY), 0n, BigInt(PAYER), BigInt(PAYEE), 5n, 7n, 1n, 0n].map((n) => n.toString(16).padStart(64, "0")).join("")}${H.slice(2)}`;
    const blocked: EvmLog = {
      address: RECEIVE_POLICY_GUARD,
      topics: [TRANSFER_BLOCKED_TOPIC, word(CURRENCY), word(PAYEE), uint(7n)],
      data: `0x${uint(1n).slice(2)}${uint(1n).slice(2)}${uint(96n).slice(2)}${uint(320n).slice(2)}${receipt.slice(2)}` as Hex,
    };
    const inner = ledgerReader(ledger([tx("pay", 20n, pay.raw, [...transferLogs(CURRENCY, PAYER, RECEIVE_POLICY_GUARD, 10000n), blocked])], heads, 6_000n));
    const reader: TempoSearchReader = {
      ...inner,
      storageAt: (a: Hex, slot: Hex, block: bigint) => (block < heads.latest ? Promise.reject(new ReaderError("history", "state pruned")) : inner.storageAt(a, slot, block)),
    };
    // The first call meets the transaction and has range left: pending, its position past it.
    const first = await tempoSplitMemo.status(ref, reader, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete" });
    const position = (first as { search: { block: bigint } }).search;
    expect(position.block).toBeGreaterThan(20n);
    // The next call reads on from there and answers as one read whole would: the transaction consumed the value and pays
    // another account, which would answer instrument-consumed; its search proving no absence (rule 10; read-status rule
    // 25), absence-unproven, naming it a foreign item, other-account, and carrying it in the position.
    const next = await tempoSplitMemo.status(ref, reader, query({ search: position as never }));
    expect(next).toMatchObject({ state: "pending", reason: "absence-unproven", search: { block: 60_001n, found: keccak256(pay.raw) } });
    expect(next.foreign.map((f) => [f.transaction, f.reason])).toEqual([[keccak256(pay.raw), "other-account"]]);
  });

  it("a use of the payer's 2D nonce lane the search meets by its NonceIncremented log answers instrument-consumed, with no state read below the head", async () => {
    const ref = await pullRef((await pulled()).credential);
    // A `0x76` transfer of the payer's, nonce 0 of 2D lane 7, signed here with Anvil's key #0 as viem hashes and encodes
    // the envelope (ox 0.14.54 `tempo/TxEnvelopeTempo.js:374-448`); it carries no H.
    const num = (n: bigint): Hex => (n === 0n ? "0x" : toHex(n));
    const fields = [num(42431n), num(1n), num(2n), num(200_000n), [[CURRENCY, "0x", "0x"]], [], num(7n), "0x", "0x", "0x", "0x", "0x", []];
    const sig = await sign({ hash: keccak256(concat(["0x76", toRlp(fields as never)])), privateKey: DEV_KEY });
    const raw = concat(["0x76", toRlp([...fields, concat([sig.r, sig.s, toHex(Number(sig.v), { size: 1 })])] as never)]) as Hex;
    // The nonce precompile's `NonceIncremented(address indexed account, uint256 indexed nonceKey, uint64 newNonce)`
    // (tempoxyz/tempo `tempo/v1.19.3` `crates/contracts/src/precompiles/nonce.rs:19`), the lane's nonce after the use being 1.
    const topic = keccak256(toHex("NonceIncremented(address,uint256,uint64)"));
    const lane: EvmLog = { address: NONCE_PRECOMPILE, topics: [topic, word(PAYER), uint(7n)], data: uint(1n) };
    const inner = ledgerReader(ledger([{ hash: keccak256(raw), block: 20n, status: 1, from: PAYER, to: CURRENCY, input: "0x", logs: [lane], raw }]));
    const refused = <T>(block: bigint, read: () => Promise<T>): Promise<T> => (block < 30n ? Promise.reject(new ReaderError("history", "state pruned")) : read());
    const reader: TempoSearchReader = {
      ...inner,
      call: (to: Hex, data: Hex, block: bigint) => refused(block, () => inner.call(to, data, block)),
      storageAt: (a: Hex, slot: Hex, block: bigint) => refused(block, () => inner.storageAt(a, slot, block)),
      nonceAt: (account: Hex, block: bigint) => refused(block, () => inner.nonceAt(account, block)),
    };
    const onLane = { ...ref, nonce: { key: "7", value: "0" } };
    // The use consumed the value and carries no H, which would answer instrument-consumed; the search proving no absence
    // (rule 10; read-status rule 25), absence-unproven, the use met by its log with no state read below the head.
    expect(await tempoSplitMemo.status(onLane, reader, query())).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { block: 31n, found: keccak256(raw) }, foreign: [] });
  });
});

