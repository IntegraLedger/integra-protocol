// The block walk on Tempo's own searches (the profile eip155-block-walk; mpp-charge-tempo-split-memo.md rules 10 to 14,
// mpp-session-evm-tempo.md rules 6 to 8). The searches of `mpp/charge/tempo/split-memo` (pull and push), `mpp/session/tempo`
// and `mpp/subscription/tempo` were log listings, which prove no absence, so every Tempo payment that never landed
// answered `pending`, `absence-unproven`. From the position at issue its reference states, each now walks the blocks
// where it would answer so, through the reader's `headers`, `blockReceipts` and `raw`: read whole, the walk proves that no act asked about
// landed from the position to the head, and with the value's read, that the instrument presented can never land, the
// read answers `failed`. The walk finds an act the listing leaves out, and holds its position to its read.
// On constructed ledgers (test/eip155-tempo-mpp-tempo-ledger.ts, one block a second) with their blocks
// (test/evm-blocks.ts): the split-memo payments are stock `mppx` 0.22.10's, signed through the vectors' oracle
// (test/eip155-tempo-mpp-split-oracle.ts) with Anvil's published development key #0; the push form's is the stored push
// vector's; the openings and activations are `0x76` transactions signed here with Anvil's published development keys.
import { readFileSync } from "node:fs";
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmCursor, type EvmLog, type EvmReceipt } from "../src/evm.js";
import { TRANSFER_TOPIC } from "../src/internal/evm.js";
import { EXPIRING_NONCE_KEY, tempoValueOf, TRANSFER_BLOCKED_TOPIC } from "../src/internal/tempo-nonce.js";
import { KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC } from "../src/internal/tempo-key-slot.js";
import { KEY_AUTHORIZED_TOPIC } from "../src/internal/tempo.js";
import { FETCHED } from "../src/mpp-challenge.js";
import { tempoSplitMemo, tempoSplitMemoPush, type TempoSplitQuery, type TempoSplitRef } from "../src/mpp-tempo.js";
import { sessionTempo, subscriptionTempo, type SessionRef } from "../src/mpp.js";
import {
  ACCESS_KEY_SPEND_TOPIC,
  CHANNEL_OPENED_V2_TOPIC,
  expiringNonceHash,
  KEY_AUTHORIZATION_WITNESS_TOPIC,
  OPEN_V1_SELECTOR,
  OPEN_V2_SELECTOR,
  RECEIVE_POLICY_GUARD,
  TIP20_CHANNEL_RESERVE,
  tempoChannelId,
  TRANSFER_WITH_MEMO_TOPIC,
} from "../src/tempo.js";
import { evmChannelId } from "../src/mpp.js";
import { ledgerHash, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { tempoLedgerReader, type TempoLedgerSpec } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, viemRead, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";
import { atIssueElsewhere, issuedAt, NO_WALK, walkingReader } from "./evm-blocks.js";
import { activationTx, anotherType, keyAuthorizationItems, signed, signedKeyAuthorization } from "./read-kit/forms/eip155-tempo-mpp-tempo.js";

const PAYEE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const PAYER = privateKeyToAccount(DEV_KEY).address.toLowerCase() as Hex;
const PAYEE = privateKeyToAccount(PAYEE_KEY).address.toLowerCase() as Hex;
const CURRENCY = "0x20c0000000000000000000000000000000000000" as const;
const NETWORK = "eip155:42431";
const H2 = "0x88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589" as Hex;
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const T0 = BigInt(NOW);
const timestamp = (b: bigint): bigint => T0 + b;

/**
 * A ledger's readers, each its log listing leaving out the transactions `holed` names: `listing`, which serves no walk's
 * member; `refusing`, a node that refuses the walk's headers and blocks' receipts, as one that holds no history does
 * (`NO_WALK`); `walking`, with the walk's members.
 */
function readers(spec: TempoLedgerSpec, holed: readonly Hex[] = [], page?: number) {
  const base = tempoLedgerReader(spec);
  const listing = {
    ...base,
    logs: async (f: Parameters<typeof base.logs>[0]) => (await base.logs(f)).filter((e) => !holed.some((h) => h.toLowerCase() === e.transactionHash.toLowerCase())),
  };
  const refusing = { ...listing, ...NO_WALK };
  const walking = walkingReader(listing, { txs: spec.txs, latest: spec.heads.latest, ...(page === undefined ? {} : { page }) });
  return { listing, refusing, walking };
}

/**
 * A read through a node that refuses the walk's reads (`readers`' `refusing`), the call given the search position or none:
 * the walk begins in the first call and moves nowhere, the pages beside it read to the latest head, so the answer is
 * `pending`, `search-incomplete`, with no range left, never `absence-unproven`, which says the search was read whole; the
 * next call, the head where it was, moves the pages nowhere either: `unreadable` by the refused read's reason (read-status
 * rule 19).
 */
async function refusedWalk(read: (search?: EvmCursor) => Promise<unknown>): Promise<void> {
  const first = (await read()) as { search?: EvmCursor };
  expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false });
  expect(first.search?.proof?.next, "the walk begun, at the search's start").toBe(first.search?.proof?.from);
  expect(await read(first.search)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
}
const heads = (final: bigint, latest = final) => ({ latest, safe: final, finalized: final });
/**
 * `reader`, its receipt of `hash` by that hash answering status 0, its logs kept, on the calls `lies` names, counted from
 * 0: an endpoint whose backend, or a proxy before it, states a failed result for a transaction that succeeded.
 */
function failedByHash<R extends { receipt(tx: Hex): Promise<EvmReceipt | null> }>(reader: R, hash: Hex, lies: (call: number) => boolean): R {
  let calls = 0;
  return {
    ...reader,
    receipt: async (tx: Hex): Promise<EvmReceipt | null> => {
      const r = await reader.receipt(tx);
      return r !== null && tx.toLowerCase() === hash.toLowerCase() && lies(calls++) ? { ...r, status: 0 } : r;
    },
  };
}
const searchOf = (a: unknown): EvmCursor => (a as { search: EvmCursor }).search;

// ── mpp/charge/tempo/split-memo.

/** A Tempo charge challenge to the payee, as lcp's `advertise` places it for the form `mode` names. */
function placed(mode: "pull" | "push", h: Hex = H): WireChallenge {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "charge",
    expires: "2026-09-21T14:18:20Z",
    request: b64({ amount: "10000", currency: CURRENCY, recipient: PAYEE, methodDetails: { chainId: 42431, feePayer: false, supportedModes: [mode] } }),
  } as WireChallenge;
  const codec = mode === "pull" ? tempoSplitMemo : tempoSplitMemoPush;
  const out = codec.advertise([offer] as never, h as never, "https://seller.example/atr", offer as never, 0);
  if (!Array.isArray(out)) throw new Error(`advertise refused: ${JSON.stringify(out)}`);
  return out[0] as unknown as WireChallenge;
}

/** The stock client's pull payment, signed at `now`, its bytes and its reference. */
async function pulled(now = NOW, h: Hex = H): Promise<{ raw: Hex; hash: Hex; ref: TempoSplitRef }> {
  const challenge = placed("pull", h);
  const paid = await mppxPays(challenge, "pull", now, DEV_KEY);
  const raw = paid.credential.payload["signature"] as Hex;
  const ref = await tempoSplitMemo.reference(paid.credential as never, challenge as never);
  if ("refused" in ref) throw new Error(ref.code);
  return { raw, hash: keccak256(raw) as Hex, ref };
}

/** The logs one `transferWithMemo` call of `currency` emits: `Transfer`, then `TransferWithMemo` where it has a memo. */
function transferLogs(from: string, to: string, amount: bigint, memo?: Hex): EvmLog[] {
  const logs: EvmLog[] = [{ address: CURRENCY, topics: [TRANSFER_TOPIC, word(from), word(to)], data: uint(amount) }];
  if (memo !== undefined) logs.push({ address: CURRENCY, topics: [TRANSFER_WITH_MEMO_TOPIC, word(from), word(to), memo], data: uint(amount) });
  return logs;
}

/** The logs the stock client's transaction emits on success: the primary with its attribution memo, then H's split. */
function paidLogs(raw: Hex): EvmLog[] {
  const primary = viemRead(raw).calls[0]!.data;
  const attribution = `0x${primary.slice(2 + 8 + 64 + 64)}` as Hex;
  return [...transferLogs(PAYER, PAYEE, 9999n, attribution), ...transferLogs(PAYER, PAYEE, 1n, H)];
}

/** The receive-policy guard's `TransferBlocked` of a transfer of `currency` it held, its receipt naming the payer and H. */
function blocked(memo: Hex): EvmLog {
  const receipt = `0x${[1n, BigInt(CURRENCY), 0n, BigInt(PAYER), BigInt(PAYEE), 5n, 7n, 1n, 0n].map((n) => n.toString(16).padStart(64, "0")).join("")}${memo.slice(2)}`;
  return {
    address: RECEIVE_POLICY_GUARD,
    topics: [TRANSFER_BLOCKED_TOPIC, word(CURRENCY), word(PAYEE), uint(7n)],
    data: `0x${uint(1n).slice(2)}${uint(1n).slice(2)}${uint(96n).slice(2)}${uint(320n).slice(2)}${receipt.slice(2)}` as Hex,
  };
}

function landed(name: string, block: bigint, raw: Hex, logs: readonly EvmLog[], status: 0 | 1 = 1): LedgerTx {
  return { hash: ledgerHash(name, raw), block, status, from: PAYER, to: CURRENCY, input: "0x", logs, raw };
}

const ledger = (txs: readonly LedgerTx[], h = heads(100n), extra: Partial<TempoLedgerSpec> = {}): TempoLedgerSpec => ({ network: NETWORK, heads: h, txs, timestamp, ...extra });
const split = (extra: Partial<TempoSplitQuery> = {}): TempoSplitQuery => ({ act: "payment", finality: "finalized", ...extra });

describe("mpp/charge/tempo/split-memo, pull: the block walk proves absence", () => {
  it("the payment presented never landed, its validBefore passed: through a node that refuses the walk, search-incomplete and then unreadable; the walk from the position given failed, instrument-unused", async () => {
    const pay = await pulled();
    expect(T0 + 100n).toBeGreaterThan(BigInt(pay.ref.validBefore!));
    const { refusing, walking } = readers(ledger([]));
    // Through a node that refuses the walk's reads, the listing beside it proves no absence.
    await refusedWalk((search) => tempoSplitMemo.status(issuedAt(pay.ref, 10n), refusing, split(search === undefined ? {} : { search })));
    // With no position at issue, no walk: the read keeps its listing and answers as before.
    expect(await tempoSplitMemo.status(pay.ref, walking, split())).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { block: 101n }, foreign: [] });
    expect(walking.members.asked.filter((a) => a.startsWith("headers"))).toEqual([]);
    // From the position at issue, the walk reads every header from the block after it to the latest head: no block holds a log
    // of the search, so the search proves absence, and the value, read at the last block below validBefore, is unconsumed.
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
    expect(walking.members.asked).toEqual(["headers 10-100"]);
  });

  it("the payer's charge under another nonce, carrying H, that the listing leaves out: the walk finds it, settled, never failed", async () => {
    const pay = await pulled();
    const retry = await pulled(NOW + 30);
    const t = landed("retry", 20n, retry.raw, paidLogs(retry.raw));
    const { refusing, walking } = readers(ledger([t]), [t.hash]);
    await refusedWalk((search) => tempoSplitMemo.status(issuedAt(pay.ref, 10n), refusing, split(search === undefined ? {} : { search })));
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split())).toMatchObject({ state: "settled", transaction: t.hash, position: 20n, presented: "no", foreign: [] });
    // One header page, and the receipts of the one block whose bloom admits a filter of the search.
    expect(walking.members.asked).toEqual(["headers 10-100", "receipts 20"]);
  });

  it("a charge whose split the payee's receive policy held, which the listing leaves out: the walk finds it by the guard's TransferBlocked, settled", async () => {
    const pay = await pulled();
    const retry = await pulled(NOW + 30);
    const primary = viemRead(retry.raw).calls[0]!.data;
    const attribution = `0x${primary.slice(2 + 8 + 64 + 64)}` as Hex;
    const t = landed("held", 20n, retry.raw, [...transferLogs(PAYER, PAYEE, 9999n, attribution), ...transferLogs(PAYER, RECEIVE_POLICY_GUARD, 1n), blocked(H)]);
    const { refusing, walking } = readers(ledger([t]), [t.hash]);
    await refusedWalk((search) => tempoSplitMemo.status(issuedAt(pay.ref, 10n), refusing, split(search === undefined ? {} : { search })));
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split())).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
  });

  it("the payment presented landed and reverted, its value consumed: the walk proves no other act landed, failed, transaction-failed", async () => {
    const pay = await pulled();
    const t = landed("pay", 20n, pay.raw, [], 0);
    const { refusing, walking } = readers(ledger([t]));
    await refusedWalk((search) => tempoSplitMemo.status(issuedAt(pay.ref, 10n), refusing, split(search === undefined ? {} : { search })));
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split())).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: t.hash, position: 20n });
  });

  it("an act the listing finds decides the answer, and the walk is not read", async () => {
    const pay = await pulled();
    const t = landed("pay", 20n, pay.raw, paidLogs(pay.raw));
    const { walking } = readers(ledger([t]));
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split())).toMatchObject({ state: "settled", transaction: t.hash, presented: "yes" });
    expect(walking.members.asked.filter((a) => a.startsWith("headers"))).toEqual([]);
  });
});

describe("mpp/charge/tempo/split-memo/push: the block walk proves absence", () => {
  it("the transaction the credential names never landed, its validBefore passed: through a node that refuses the walk, search-incomplete and then unreadable; the walk failed, instrument-unused", async () => {
    const SPLIT = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-tempo-split-memo.json", import.meta.url), "utf8"));
    const f = SPLIT.push;
    const credential = JSON.parse(Buffer.from(f.authorization.replace(/^Payment /, ""), "base64url").toString("utf8"));
    const ref = await tempoSplitMemoPush.reference({ ...credential, [FETCHED]: { transaction: f.fetched.transaction, blockNumber: 17n, logs: [], raw: f.fetched.raw } }, f.placed);
    if ("refused" in ref) throw new Error(ref.code);
    expect(T0 + 100n).toBeGreaterThan(BigInt(ref.validBefore!));
    // The endpoint returns the named transaction's signed bytes, which no block includes.
    const named = (r: ReturnType<typeof readers>["listing"] | ReturnType<typeof readers>["refusing"]) => ({ ...r, raw: async (tx: Hex) => (tx.toLowerCase() === f.fetched.transaction.toLowerCase() ? f.fetched.raw : r.raw(tx)) });
    const { refusing, walking } = readers(ledger([]));
    await refusedWalk((search) => tempoSplitMemoPush.status(issuedAt(ref, 10n), named(refusing), split(search === undefined ? {} : { search })));
    const w = { ...named(walking), headers: walking.headers, blockReceipts: walking.blockReceipts };
    expect(await tempoSplitMemoPush.status(issuedAt(ref, 10n), w, split())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });
});

describe("the walk's position and what holds it", () => {
  it("moves on in every call through a reader that serves one header a call, carries its position, and answers once it reaches the head", async () => {
    const pay = await pulled();
    const { walking } = readers(ledger([], heads(200n)), [], 1);
    const first = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { block: 201n, proof: { from: 11n, next: 74n } } });
    const second = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split({ search: searchOf(first) }));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { block: 201n, proof: { from: 11n, next: 137n } } });
    // Each call first reads the block before its position, its hash the one the position carries, or the one the position
    // at issue states, and 63 more.
    const third = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split({ search: searchOf(second) }));
    expect(third).toMatchObject({ state: "pending", reason: "search-incomplete", search: { block: 201n, proof: { from: 11n, next: 200n } } });
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split({ search: searchOf(third) }))).toEqual({
      state: "failed",
      reason: "instrument-unused",
      through: 200n,
      finality: "finalized",
      foreign: [],
    });
  });

  it("a walk position of another search, or begun after another position, is refused before it is read: unreadable, unparseable", async () => {
    const pay = await pulled();
    const other = await pulled(NOW, H2);
    const { walking } = readers(ledger([], heads(200n)), [], 1);
    const first = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split());
    const carried = searchOf(first);
    expect(carried.proof).toBeDefined();
    const asked = walking.members.asked.length;
    // Another sale's search, with the position the first gave.
    expect(await tempoSplitMemo.status(issuedAt(other.ref, 10n), walking, split({ search: carried }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    // The same search from another position.
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 9n), walking, split({ search: carried }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(walking.members.asked.length).toBe(asked);
  });

  it("a read that fails after the walk moved on answers search-incomplete there, and the call that begins there unreadable by its reason", async () => {
    const pay = await pulled();
    const base = readers(ledger([], heads(200n)), [], 1).walking;
    const { ReaderError } = await import("../src/evm.js");
    const reader = { ...base, headers: (a: bigint, b: bigint) => (a === 100n ? Promise.reject(new ReaderError("transport", "connection reset")) : base.headers(a, b)) };
    const first = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), reader, split());
    const second = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), reader, split({ search: searchOf(first) }));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 100n } } });
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), reader, split({ search: searchOf(second) }))).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("an act above the final head that the walk met is met again by the next call, which settles on it once final", async () => {
    const pay = await pulled();
    const retry = await pulled(NOW + 30);
    const t = landed("retry", 45n, retry.raw, paidLogs(retry.raw));
    const one = readers(ledger([t], heads(40n, 50n)), [t.hash]).walking;
    const first = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), one, split());
    expect(first).toMatchObject({ state: "pending", reason: "below-mark", transaction: t.hash, search: { proof: { next: 45n } } });
    const two = readers(ledger([t], heads(50n, 60n)), [t.hash]).walking;
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), two, split({ search: searchOf(first) }))).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
  });

  // The endpoint answers the transaction's receipt by its hash with a failed result and its logs; the block's receipts,
  // held whole to the header's receipts root, give it succeeded. The walk holds the receipt it keeps to the receipt by
  // hash, its status among the members the root covers (eip155-block-walk rule 8): where the endpoint answers so at
  // every read, it is out of form at block 20, the walk ends there, and the call that begins there is unreadable; where
  // it answers so at the lookup before the search alone, the walk's receipt classes the transaction. Never failed.
  it("a receipt read by hash that states a failed result for a transaction that succeeded: at every read, the walk ends at its block, unparseable; at the lookup alone, read by the walk's receipt, settled; never failed", async () => {
    const pay = await pulled();
    const t = landed("pay", 20n, pay.raw, paidLogs(pay.raw));
    const ref = { ...pay.ref, transaction: t.hash };
    const always = failedByHash(readers(ledger([t])).walking, t.hash, () => true);
    const first = await tempoSplitMemo.status(issuedAt(ref, 10n), always, split());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { from: 11n, next: 20n } } });
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), always, split({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    const once = failedByHash(readers(ledger([t])).walking, t.hash, (call) => call === 0);
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), once, split())).toMatchObject({ state: "settled", transaction: t.hash, presented: "yes" });
  });
});

// ── mpp/session/tempo.

const RESERVE = TIP20_CHANNEL_RESERVE;
const V1_ESCROW = "0xe1c4d3dce17bc111181ddf716f75bae49e61a336" as Hex;
const ZERO = "0x0000000000000000000000000000000000000000" as Hex;
const DEPOSIT = 10_000_000n;

/** A v2 opening the payer signs under the expiring nonce `nonce`, its salt `salt`, valid before `validBefore`. */
async function openingV2(nonce: bigint, validBefore: bigint, salt: Hex = H) {
  const call = `${OPEN_V2_SELECTOR}${word(PAYEE).slice(2)}${word(ZERO).slice(2)}${word(CURRENCY).slice(2)}${uint(DEPOSIT).slice(2)}${salt.slice(2)}${word(ZERO).slice(2)}` as Hex;
  const raw = await signed(DEV_KEY, [[RESERVE, call]], EXPIRING_NONCE_KEY, nonce, validBefore);
  const wire = Buffer.from(raw.slice(2), "hex");
  const v = tempoValueOf(wire)!;
  const nonceHash = expiringNonceHash(wire, PAYER) as Hex;
  const channel = tempoChannelId({ payer: PAYER, payee: PAYEE, operator: ZERO, token: CURRENCY, salt, authorizedSigner: ZERO, expiringNonceHash: nonceHash, escrow: RESERVE, chainId: 42431 }) as Hex;
  const log: EvmLog = {
    address: RESERVE,
    topics: [CHANNEL_OPENED_V2_TOPIC, channel, word(PAYER), word(PAYEE)],
    data: `0x${[ZERO, CURRENCY, ZERO].map((a) => word(a).slice(2)).join("")}${salt.slice(2)}${nonceHash.slice(2)}${uint(DEPOSIT).slice(2)}` as Hex,
  };
  const ref = {
    network: NETWORK,
    payee: PAYEE,
    opened: { address: RESERVE, version: "v2", channel, h: salt, chainId: 42431 },
    payer: PAYER,
    signed: v.signed,
    nonce: { key: v.key.toString(), value: v.nonce.toString() },
    validBefore: validBefore.toString(),
  } as unknown as SessionRef;
  return { raw, hash: keccak256(raw) as Hex, channel, ref, logs: [...transferLogs(PAYER, RESERVE, DEPOSIT), log] };
}

/** A v1 opening the payer signs on a 2D lane, its salt H, valid before `validBefore`. */
async function openingV1(validBefore: bigint) {
  const call = `${OPEN_V1_SELECTOR}${word(PAYEE).slice(2)}${word(CURRENCY).slice(2)}${uint(DEPOSIT).slice(2)}${H.slice(2)}${word(ZERO).slice(2)}` as Hex;
  const raw = await signed(DEV_KEY, [[V1_ESCROW, call]], 7n, 0n, validBefore);
  const v = tempoValueOf(Buffer.from(raw.slice(2), "hex"))!;
  const channel = evmChannelId({ payer: PAYER, payee: PAYEE, token: CURRENCY, salt: H, authorizedSigner: ZERO, escrow: V1_ESCROW, chainId: 42431 }) as Hex;
  const ref = {
    network: NETWORK,
    payee: PAYEE,
    opened: { address: V1_ESCROW, version: "v1", channel, h: H, chainId: 42431 },
    payer: PAYER,
    signed: v.signed,
    nonce: { key: v.key.toString(), value: v.nonce.toString() },
    validBefore: validBefore.toString(),
  } as unknown as SessionRef;
  return { raw, ref };
}

const session = (extra: Record<string, unknown> = {}) => ({ act: "payment", finality: "finalized", ...extra }) as never;

describe("mpp/session/tempo: the block walk proves absence", () => {
  it("a v2 opening that never landed, its validBefore passed: through a node that refuses the walk, search-incomplete and then unreadable; the walk failed, instrument-unused", async () => {
    const o = await openingV2(11n, T0 + 30n);
    const { refusing, walking } = readers(ledger([]));
    await refusedWalk((search) => sessionTempo.status(issuedAt(o.ref as never, 10n), refusing as never, session(search === undefined ? {} : { search })));
    expect(await sessionTempo.status(o.ref as never, walking as never, session())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(await sessionTempo.status(issuedAt(o.ref as never, 10n), walking as never, session())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });

  it("the payer's opening of another sale's channel, its salt not H, in a transaction lcp cannot decode, holds no absence of this sale: the walk failed, instrument-unused", async () => {
    const o = await openingV2(11n, T0 + 30n);
    const foreign = await openingV2(30n, T0 + 50n, H2);
    // A 0x76 transaction whose envelope lcp cannot decode, its hash its bytes' keccak-256, holding the payer's opening of
    // another sale's channel, salt H2: no act of this sale and no foreign item, which carries H.
    const raw = "0x76c0ffee" as Hex;
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 1, from: PAYER, to: RESERVE, input: "0x", logs: foreign.logs, raw };
    const { refusing, walking } = readers(ledger([t]));
    await refusedWalk((search) => sessionTempo.status(issuedAt(o.ref as never, 10n), refusing as never, session(search === undefined ? {} : { search })));
    expect(await sessionTempo.status(issuedAt(o.ref as never, 10n), walking as never, session())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
    // The search read no receipt or signed bytes of it.
    expect(walking.members.asked.some((a) => a.includes(t.hash))).toBe(false);
  });

  it("a v1 opening that never landed, its validBefore passed: the walk failed, instrument-unused", async () => {
    const o = await openingV1(T0 + 30n);
    const { refusing, walking } = readers(ledger([]));
    await refusedWalk((search) => sessionTempo.status(issuedAt(o.ref as never, 10n), refusing as never, session(search === undefined ? {} : { search })));
    expect(await sessionTempo.status(issuedAt(o.ref as never, 10n), walking as never, session())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });

  it("the payer's v2 opening under another expiring nonce, carrying H, is under another channel id: the search by the payer meets it, settled", async () => {
    const presented = await openingV2(11n, T0 + 30n);
    const retry = await openingV2(12n, T0 + 60n);
    expect(retry.channel).not.toBe(presented.channel);
    const t: LedgerTx = { hash: retry.hash, block: 20n, status: 1, from: PAYER, to: RESERVE, input: "0x", logs: retry.logs, raw: retry.raw };
    // The listing meets it by the payer's topic; left out of the listing, the walk meets it.
    expect(await sessionTempo.status(issuedAt(presented.ref as never, 10n), readers(ledger([t])).listing as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
    const { refusing, walking } = readers(ledger([t]), [t.hash]);
    await refusedWalk((search) => sessionTempo.status(issuedAt(presented.ref as never, 10n), refusing as never, session(search === undefined ? {} : { search })));
    expect(await sessionTempo.status(issuedAt(presented.ref as never, 10n), walking as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
  });

  it("a receipt read by hash that states a failed result for an opening that succeeded: at every read, the walk ends at its block, unparseable; at the lookup alone, read by the walk's receipt, settled; never failed", async () => {
    const o = await openingV2(11n, T0 + 60n);
    const t: LedgerTx = { hash: o.hash, block: 20n, status: 1, from: PAYER, to: RESERVE, input: "0x", logs: o.logs, raw: o.raw };
    const ref = { ...(o.ref as object), transaction: t.hash } as unknown as SessionRef;
    const always = failedByHash(readers(ledger([t])).walking, t.hash, () => true);
    const first = await sessionTempo.status(issuedAt(ref as never, 10n), always as never, session());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { from: 11n, next: 20n } } });
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), always as never, session({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    const once = failedByHash(readers(ledger([t])).walking, t.hash, (call) => call === 0);
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), once as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "yes" });
  });

  it("a walk position of another sale's session of the same payer at the same escrow is refused before it is read: unreadable, unparseable", async () => {
    // Sales A (H) and B (H2), both v2 sessions of the payer at the reserve, both given the position 10. B's presented
    // opening never landed; the payer's retry carrying H2 landed at block 20, and the listing leaves it out.
    const a = await openingV2(11n, T0 + 30n, H);
    const b = await openingV2(21n, T0 + 30n, H2);
    const retry = await openingV2(22n, T0 + 40n, H2);
    const t: LedgerTx = { hash: retry.hash, block: 20n, status: 1, from: PAYER, to: RESERVE, input: "0x", logs: retry.logs, raw: retry.raw };
    expect(await sessionTempo.status(issuedAt(b.ref as never, 10n), readers(ledger([t], heads(200n)), [t.hash]).walking as never, session())).toMatchObject({
      state: "settled",
      transaction: t.hash,
    });
    // A's first call walks blocks 11 to 72, meeting B's retry, no act of A's, and gives its position.
    const { walking } = readers(ledger([t], heads(200n)), [t.hash], 1);
    const first = await sessionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { from: 11n, next: 73n } } });
    const asked = walking.members.asked.length;
    // B given A's position: its walk would resume past its own act. Refused before anything is read.
    expect(await sessionTempo.status(issuedAt(b.ref as never, 10n), walking as never, session({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(walking.members.asked.length).toBe(asked);
  });

  it("a walk position of another search is refused before it is read: unreadable, unparseable", async () => {
    const o = await openingV2(11n, T0 + 30n);
    const other = await openingV1(T0 + 30n);
    const { walking } = readers(ledger([], heads(200n)), [], 1);
    const first = await sessionTempo.status(issuedAt(o.ref as never, 10n), walking as never, session());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { from: 11n, next: 74n } } });
    expect(await sessionTempo.status(issuedAt(other.ref as never, 10n), walking as never, session({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

// ── mpp/subscription/tempo.

const KEYCHAIN = "0xaaaaaaaa00000000000000000000000000000000" as Hex;
const ACCESS_KEY = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
const OTHER_KEY = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" as Hex;

/** The key authorization presented, for `keyId`, its expiry `expiry`, its witness H, and the reference of its activation. */
async function authorization(keyId: Hex, expiry: bigint) {
  const ka = await signedKeyAuthorization(DEV_KEY, keyAuthorizationItems(CURRENCY, keyId, [PAYEE], expiry, H));
  const ref = {
    network: NETWORK,
    payee: PAYEE,
    bindingLog: { address: KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: H },
    accessKey: { keyId: ACCESS_KEY, token: CURRENCY, to: H, expiry: expiry.toString() },
    payer: PAYER,
    signed: keccak256(ka.bytes) as Hex,
  } as unknown as SessionRef;
  return { ka, ref };
}
const witnessLog = (account: Hex): EvmLog => ({ address: KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC, word(account), H], data: "0x" });
/** The keychain's `KeyAuthorized(account, keyId, signatureType, expiry)`, which it emits after the witness log. */
const keyAuthorizedLog = (account: Hex, keyId: Hex, expiry: bigint): EvmLog => ({
  address: KEYCHAIN,
  topics: [KEY_AUTHORIZED_TOPIC, word(account), word(keyId)],
  data: `0x${uint(0n).slice(2)}${uint(expiry).slice(2)}` as Hex,
});
/**
 * The logs of a reverted activation's failed receipt, in the order the recorded Moderato receipt holds them
 * (test/fixtures/tempo-access-key.json, revertedActivation; Moderato block 36,884,766 in test/fixtures/tempo-blocks.json.gz):
 * the keychain's `KeyAuthorizationWitness` of the account and H, its `KeyAuthorized` of the account and the key, its
 * `AccessKeySpend` of the fee the key paid, and the fee's `Transfer` to the fee manager.
 */
function revertedActivationLogs(account: Hex, keyId: Hex, expiry: bigint): EvmLog[] {
  return [
    witnessLog(account),
    keyAuthorizedLog(account, keyId, expiry),
    { address: KEYCHAIN, topics: [ACCESS_KEY_SPEND_TOPIC, word(account), word(keyId), word(CURRENCY)], data: `0x${uint(4951n).slice(2)}${uint(5049n).slice(2)}` as Hex },
    { address: CURRENCY, topics: [TRANSFER_TOPIC, word(account), word("0xfeec000000000000000000000000000000000000")], data: uint(4880n) },
  ];
}
/**
 * A ledger's walking reader whose failed receipts keep their logs, as a Tempo receipt keeps the keychain's logs of an
 * inline key authorization written before the calls' checkpoint (the recorded Moderato receipt of a reverted activation
 * in test/fixtures/tempo-access-key.json holds its `KeyAuthorizationWitness` and `KeyAuthorized`).
 */
function tempoWalking(spec: TempoLedgerSpec) {
  return walkingReader(tempoLedgerReader(spec), { txs: spec.txs, latest: spec.heads.latest, keepsFailedLogs: true });
}

describe("mpp/subscription/tempo: the block walk proves absence", () => {
  it("the key authorization presented never landed, its expiry passed: through a node that refuses the walk, search-incomplete and then unreadable; the walk failed, instrument-unused", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 50n);
    const { refusing, walking } = readers(ledger([]));
    await refusedWalk((search) => subscriptionTempo.status(issuedAt(a.ref as never, 10n), refusing as never, session(search === undefined ? {} : { search })));
    expect(await subscriptionTempo.status(a.ref as never, walking as never, session())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });

  it("the payer's activation of another key carrying H, which the listing leaves out: the walk finds it, settled", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 50n);
    const other = await signedKeyAuthorization(DEV_KEY, keyAuthorizationItems(CURRENCY, OTHER_KEY, [PAYEE], T0 + 90n, H));
    const raw = await activationTx(DEV_KEY, other.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 1, from: PAYER, to: null, input: "0x", logs: [witnessLog(PAYER)], raw };
    const { refusing, walking } = readers(ledger([t]), [t.hash]);
    await refusedWalk((search) => subscriptionTempo.status(issuedAt(a.ref as never, 10n), refusing as never, session(search === undefined ? {} : { search })));
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
  });

  it("the payer's burn of H as a witness: through a node that refuses the walk, search-incomplete and then unreadable; the walk failed, instrument-consumed, naming the burn", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 500n);
    const raw = await anotherType(DEV_KEY, "the payer's burn of H");
    const burn: EvmLog = { address: KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC, word(PAYER), H], data: "0x" };
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 1, from: PAYER, to: KEYCHAIN, input: "0x", logs: [burn], raw };
    const { refusing, walking } = readers(ledger([t]));
    await refusedWalk((search) => subscriptionTempo.status(issuedAt(a.ref as never, 10n), refusing as never, session(search === undefined ? {} : { search })));
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session())).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: t.hash, carries: "other-kind" });
  });

  it("a receipt read by hash that states a failed result for an activation that succeeded: at every read, the walk ends at its block, unparseable; at the lookup alone, read by the walk's receipt, settled; never failed", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 500n);
    const raw = await activationTx(DEV_KEY, a.ka.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 1, from: PAYER, to: null, input: "0x", logs: [witnessLog(PAYER)], raw };
    const ref = { ...(a.ref as object), transaction: t.hash } as unknown as SessionRef;
    const always = failedByHash(readers(ledger([t])).walking, t.hash, () => true);
    const first = await subscriptionTempo.status(issuedAt(ref as never, 10n), always as never, session());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { from: 11n, next: 20n } } });
    expect(await subscriptionTempo.status(issuedAt(ref as never, 10n), always as never, session({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    const once = failedByHash(readers(ledger([t])).walking, t.hash, (call) => call === 0);
    expect(await subscriptionTempo.status(issuedAt(ref as never, 10n), once as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "yes" });
  });

  it("a reverted activation of the presented key, in the recorded Moderato receipt's shape, its witness with H and its key's KeyAuthorized held to the root by the walk and the key in force at the final mark: settled, reverted, never failed", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 500n);
    const raw = await activationTx(DEV_KEY, a.ka.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 0, from: PAYER, to: null, input: "0x", logs: revertedActivationLogs(PAYER, ACCESS_KEY, T0 + 500n), raw };
    const walking = tempoWalking(ledger([t]));
    // A listing proves no absence; the walk holds the failed receipt, with its logs, to the block's receipts root.
    await refusedWalk((search) => subscriptionTempo.status(issuedAt(a.ref as never, 10n), { ...walking, ...NO_WALK } as never, session(search === undefined ? {} : { search })));
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session())).toMatchObject({
      state: "settled",
      transaction: t.hash,
      position: 20n,
      finality: "finalized",
      presented: "yes",
      reverted: true,
      named: PAYEE,
    });
    expect(walking.members.asked).toContain("receipts 20");
  });

  it("the same reverted activation where H is in its receipt read by hash alone, the walk not holding it to a root: pending, never failed", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 500n);
    const raw = await activationTx(DEV_KEY, a.ka.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 0, from: PAYER, to: null, input: "0x", logs: revertedActivationLogs(PAYER, ACCESS_KEY, T0 + 500n), raw };
    // An endpoint whose block receipts give a failed receipt no log: the walk does not meet it; the slot's read finds it,
    // and its receipt by hash keeps the logs. With no walk, H is in that receipt alone: absence-unproven.
    const walking = readers(ledger([t])).walking;
    expect(await subscriptionTempo.status(a.ref as never, walking as never, session())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    // Through the walk, which read block 20 whole by its receipts root, a receipt by hash that keeps the witness log the
    // walk keeps is one the walk would have met there: out of the reader's form (eip155-block-walk rule 8), the walk held
    // at block 20, and the call that begins there unreadable, unparseable.
    const first = await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 20n } } });
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("the same reverted activation whose key the payer revoked after it: still settled, the key read in force after the activation's block; one revoked in that block itself: pending, absence-unproven", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 500n);
    const raw = await activationTx(DEV_KEY, a.ka.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 0, from: PAYER, to: null, input: "0x", logs: revertedActivationLogs(PAYER, ACCESS_KEY, T0 + 500n), raw };
    // Revoked at block 50, after the activation and below the final head: a settled answer states a historical act.
    const later = tempoWalking(ledger([t], heads(100n), { keys: [{ account: PAYER, keyId: ACCESS_KEY, from: 20n, revoked: 50n }] }));
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), later as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "yes", reverted: true });
    // Revoked in block 20 itself: the state after the activation's block shows the key not in force.
    const same = tempoWalking(ledger([t], heads(100n), { keys: [{ account: PAYER, keyId: ACCESS_KEY, from: 20n, revoked: 20n }] }));
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), same as never, session())).toMatchObject({ state: "pending", reason: "absence-unproven" });
  });

  it("a reverted activation of another key, carrying H for the payee, held to the root by the walk, its key in force: the act under another key, settled, reverted, never failed", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 50n);
    const other = await signedKeyAuthorization(DEV_KEY, keyAuthorizationItems(CURRENCY, OTHER_KEY, [PAYEE], T0 + 900n, H));
    const raw = await activationTx(DEV_KEY, other.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 0, from: PAYER, to: null, input: "0x", logs: revertedActivationLogs(PAYER, OTHER_KEY, T0 + 900n), raw };
    // The presented key's expiry passed at the final head, its slot never registered.
    const walking = tempoWalking(ledger([t]));
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "no", reverted: true });
    expect(walking.members.asked).toContain("receipts 20");
  });

  it("a walk position of another search is refused before it is read: unreadable, unparseable", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 50n);
    const pay = await pulled();
    const { walking } = readers(ledger([], heads(200n)), [], 1);
    const first = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split());
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

// ── A transaction read by its hash, which the walk did not meet, held to the value's state and to the walk's blocks.

/**
 * A reader whose receipt of `tx` by its hash is `stale`, as a receipt cache answers after the notarized block that held it
 * was replaced, or as an edit gives it; every other read, the transaction's signed bytes among them, as `r` answers it.
 */
function staleReceipt<R extends { receipt(t: Hex): Promise<EvmReceipt | null> }>(r: R, tx: Hex, stale: Omit<EvmReceipt, "transactionHash">): R {
  return { ...r, receipt: async (t: Hex) => (t.toLowerCase() === tx.toLowerCase() ? { transactionHash: tx, ...stale } : r.receipt(t)) };
}
/** A reader that answers the signed bytes `raw` for the transaction `tx`, as a node that holds it in its pool does. */
function serving<R extends { raw(t: Hex): Promise<Hex | null> }>(r: R, tx: Hex, raw: Hex): R {
  return { ...r, raw: async (t: Hex) => (t.toLowerCase() === tx.toLowerCase() ? raw : r.raw(t)) };
}
/** A block hash no block of a constructed ledger has: the hash of block `n` as a replaced block held it. */
const replaced = (n: bigint): Hex => `0xdead${n.toString(16).padStart(60, "0")}` as Hex;

describe("a transaction read by its hash that the walk did not meet: held to the value's state and to the blocks the walk read", () => {
  // A receipt by hash that places a take of the value at or below a block the value reads unconsumed at is shown not to
  // have taken it (eip155-block-walk rule 8): set aside, it decides nothing, and the value, read unconsumed at the final
  // mark and at the latest head, its bound not passed, answers instrument-live.
  it("split-memo pull: a receipt by hash stating a revert at a final block for the payment presented, which never landed and can still land: pending, never failed", async () => {
    const pay = await pulled();
    // The final head's timestamp is below validBefore: the payment presented can still land.
    expect(T0 + 15n).toBeLessThan(BigInt(pay.ref.validBefore!));
    const walking = serving(readers(ledger([], heads(15n))).walking, pay.hash, pay.raw);
    const ref = { ...pay.ref, transaction: pay.hash };
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), walking, split())).toMatchObject({ state: "pending", reason: "instrument-live" });
    // The value reads unconsumed at the final head, below which the receipt places the transaction's consumption.
    const stale = staleReceipt(walking, pay.hash, { status: 0, blockNumber: 12n, logs: [] });
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), stale, split())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("split-memo push: the transaction the credential names, by a receipt stating a revert at a final block, never landed and can still land: pending, never failed", async () => {
    const SPLIT = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-tempo-split-memo.json", import.meta.url), "utf8"));
    const f = SPLIT.push;
    const credential = JSON.parse(Buffer.from(f.authorization.replace(/^Payment /, ""), "base64url").toString("utf8"));
    const ref = await tempoSplitMemoPush.reference({ ...credential, [FETCHED]: { transaction: f.fetched.transaction, blockNumber: 17n, logs: [], raw: f.fetched.raw } }, f.placed);
    if ("refused" in ref) throw new Error(ref.code);
    const window = BigInt(ref.validBefore!) - T0;
    expect(window).toBeGreaterThan(15n);
    const { walking } = readers(ledger([], heads(15n)));
    const named = serving(walking, f.fetched.transaction as Hex, f.fetched.raw as Hex);
    expect(await tempoSplitMemoPush.status(issuedAt(ref, 10n), named, split())).toMatchObject({ state: "pending", reason: "instrument-live" });
    const stale = staleReceipt(named, f.fetched.transaction as Hex, { status: 0, blockNumber: 12n, logs: [] });
    expect(await tempoSplitMemoPush.status(issuedAt(ref, 10n), stale, split())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("session v2: the opening the reference names, by a receipt stating a revert at a final block, never landed and can still land: pending, never failed", async () => {
    const o = await openingV2(11n, T0 + 60n);
    const walking = serving(readers(ledger([], heads(15n))).walking, o.hash, o.raw);
    const ref = { ...(o.ref as object), transaction: o.hash } as unknown as SessionRef;
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), walking as never, session())).toMatchObject({ state: "pending", reason: "instrument-live" });
    const stale = staleReceipt(walking, o.hash, { status: 0, blockNumber: 12n, logs: [] });
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), stale as never, session())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("subscription: a receipt by hash stating a reverted activation at a final block that registered the key, which the slot reads unregistered: pending, never failed", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 500n);
    // The payer's activation of the presented key under a key authorization that names another account, never landed:
    // its receipt by hash states it reverted at block 12, with the witness log the keychain writes before the calls run.
    const other = await signedKeyAuthorization(DEV_KEY, keyAuthorizationItems(CURRENCY, ACCESS_KEY, ["0x4444444444444444444444444444444444444444"], T0 + 500n, H));
    const raw = await activationTx(DEV_KEY, other.item, 300_000n);
    const hash = keccak256(raw) as Hex;
    const withRaw = serving(readers(ledger([], heads(15n))).walking, hash, raw);
    const ref = { ...(a.ref as object), transaction: hash } as unknown as SessionRef;
    expect(await subscriptionTempo.status(issuedAt(ref as never, 10n), withRaw as never, session())).toMatchObject({ state: "pending", reason: "instrument-live" });
    const stale = staleReceipt(withRaw, hash, { status: 0, blockNumber: 12n, logs: [witnessLog(PAYER)] });
    expect(await subscriptionTempo.status(issuedAt(ref as never, 10n), stale as never, session())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("split-memo pull: the payment presented reverted at block 13, its receipt by hash naming block 12 of a replaced chain, a block the walk read: not read as it states, never failed at block 12", async () => {
    const pay = await pulled();
    const t = landed("pay", 13n, pay.raw, [], 0);
    const { walking } = readers(ledger([t]));
    const ref = { ...pay.ref, transaction: t.hash };
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), walking, split())).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: t.hash, position: 13n });
    const stale = staleReceipt(walking, t.hash, { status: 0, blockNumber: 12n, blockHash: replaced(12n), logs: [] });
    const first = await tempoSplitMemo.status(issuedAt(ref, 10n), stale, split());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 12n } } });
    // The next call reads block 12 again, and the receipt by hash again names it under another hash: a fault no call
    // passes, out of the reader's form.
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), stale, split({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("subscription: the payer's keychain call that registered the presented key at block 13, found by the slot's read, its receipt by hash naming block 12 of a replaced chain: not read as it states, never failed at block 12", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 500n);
    // `authorizeAdminKey(ACCESS_KEY, secp256k1, H2)`: the payer's own keychain call, an act of another kind carrying no H.
    const call = `0x9a424307${word(ACCESS_KEY).slice(2)}${uint(0n).slice(2)}${H2.slice(2)}` as Hex;
    const raw = await activationTx(DEV_KEY, undefined, 300_000n, [[KEYCHAIN, call]]);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 13n, status: 1, from: PAYER, to: KEYCHAIN, input: "0x", logs: [], raw };
    const spec = ledger([t], heads(100n), { keys: [{ account: PAYER, keyId: ACCESS_KEY, from: 13n }] });
    const walking = readers(spec).walking;
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session())).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: t.hash, position: 13n });
    const stale = staleReceipt(walking, t.hash, { status: 1, blockNumber: 12n, blockHash: replaced(12n), logs: [] });
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), stale as never, session())).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 12n } } });
  });

  it("session v2: the opening reverted at block 13, its receipt by hash naming block 12 of a replaced chain, a block the walk read: not read as it states, never failed at block 12", async () => {
    const o = await openingV2(11n, T0 + 60n);
    const t: LedgerTx = { hash: o.hash, block: 13n, status: 0, from: PAYER, to: RESERVE, input: "0x", logs: [], raw: o.raw };
    const { walking } = readers(ledger([t]));
    const ref = { ...(o.ref as object), transaction: o.hash } as unknown as SessionRef;
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), walking as never, session())).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: o.hash, position: 13n });
    const stale = staleReceipt(walking, o.hash, { status: 0, blockNumber: 12n, blockHash: replaced(12n), logs: [] });
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), stale as never, session())).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 12n } } });
  });
});

// ── The walk's hold above the final head and its progress across calls, on the session and the activation.

describe("the walk's hold and progress on the session and the activation", () => {
  it("session: the payer's retry opening above the final head that the walk met is met again by the next call, which settles on it once final", async () => {
    const presented = await openingV2(11n, T0 + 30n);
    const retry = await openingV2(12n, T0 + 44n);
    const t: LedgerTx = { hash: retry.hash, block: 45n, status: 1, from: PAYER, to: RESERVE, input: "0x", logs: retry.logs, raw: retry.raw };
    const first = await sessionTempo.status(issuedAt(presented.ref as never, 10n), readers(ledger([t], heads(40n, 50n)), [t.hash]).walking as never, session());
    expect(first).toMatchObject({ state: "pending", reason: "below-mark", transaction: t.hash, search: { proof: { next: 45n } } });
    const two = readers(ledger([t], heads(50n, 60n)), [t.hash]).walking;
    expect(await sessionTempo.status(issuedAt(presented.ref as never, 10n), two as never, session({ search: searchOf(first) }))).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
  });

  it("activation: the payer's activation of another key carrying H above the final head that the walk met is met again by the next call, which settles on it once final", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 35n);
    const other = await signedKeyAuthorization(DEV_KEY, keyAuthorizationItems(CURRENCY, OTHER_KEY, [PAYEE], T0 + 90n, H));
    const raw = await activationTx(DEV_KEY, other.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 45n, status: 1, from: PAYER, to: null, input: "0x", logs: [witnessLog(PAYER)], raw };
    const first = await subscriptionTempo.status(issuedAt(a.ref as never, 10n), readers(ledger([t], heads(40n, 50n)), [t.hash]).walking as never, session());
    expect(first).toMatchObject({ state: "pending", reason: "below-mark", transaction: t.hash, search: { proof: { next: 45n } } });
    const two = readers(ledger([t], heads(60n, 70n)), [t.hash]).walking;
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), two as never, session({ search: searchOf(first) }))).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
  });

  it("session: a read that fails after the carried walk moved on answers search-incomplete there, and the call that begins there unreadable by its reason", async () => {
    const o = await openingV2(11n, T0 + 30n);
    const { ReaderError } = await import("../src/evm.js");
    const base = readers(ledger([], heads(200n)), [], 1).walking;
    const reader = { ...base, headers: (a: bigint, b: bigint) => (a === 100n ? Promise.reject(new ReaderError("transport", "connection reset")) : base.headers(a, b)) };
    const first = await sessionTempo.status(issuedAt(o.ref as never, 10n), reader as never, session());
    const second = await sessionTempo.status(issuedAt(o.ref as never, 10n), reader as never, session({ search: searchOf(first) }));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 100n } } });
    expect(await sessionTempo.status(issuedAt(o.ref as never, 10n), reader as never, session({ search: searchOf(second) }))).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("activation: a read that fails after the carried walk moved on answers search-incomplete there, and the call that begins there unreadable by its reason", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 50n);
    const { ReaderError } = await import("../src/evm.js");
    const base = readers(ledger([], heads(200n)), [], 1).walking;
    const reader = { ...base, headers: (x: bigint, y: bigint) => (x === 100n ? Promise.reject(new ReaderError("transport", "connection reset")) : base.headers(x, y)) };
    const first = await subscriptionTempo.status(issuedAt(a.ref as never, 10n), reader as never, session());
    const second = await subscriptionTempo.status(issuedAt(a.ref as never, 10n), reader as never, session({ search: searchOf(first) }));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 100n } } });
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), reader as never, session({ search: searchOf(second) }))).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });
});

// ── A position at issue past the instrument's lapse (the pairing's own rule, under read-status rule 28), and a receipt
// read by hash that names a block the walk read in an earlier call.

describe("a position at issue past the instrument's lapse: failed, before-position, naming no transaction", () => {
  // read-status rule 16 answers before-position only naming the transaction that consumed the instrument, so the lapse
  // reading, which names none, is each Tempo pairing's own rule, stated under rule 28, and is never cited as rule 16's.
  it("the Tempo profiles and reads state the lapse reading as a rule of their own, never as read-status rule 16's", () => {
    const text = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const files = ["../profiles/mpp-charge-tempo-split-memo.md", "../profiles/mpp-session-evm-tempo.md", "../src/internal/tempo-walk.ts", "../src/mpp-tempo.ts", "../src/mpp-session.ts"];
    expect(files.filter((f) => /rule 16's reading/.test(text(f)))).toEqual([]);
    const rule13 = text("../profiles/mpp-charge-tempo-split-memo.md").split("\n").find((l) => l.startsWith("13. "))!;
    expect(rule13).toContain("this pairing answers it by a rule of its own (`read-status` rule 28)");
  });
  it("split-memo pull: the payment never landed, its validBefore at or before the position's timestamp: before-position, never instrument-unused", async () => {
    const pay = await pulled();
    // Block 40's timestamp is past validBefore: no block from the position on can include the payment.
    expect(T0 + 40n).toBeGreaterThanOrEqual(BigInt(pay.ref.validBefore!));
    const { walking } = readers(ledger([]));
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 40n), walking, split())).toEqual({ state: "failed", reason: "before-position", through: 100n, finality: "finalized", foreign: [] });
    // A position before the lapse reads the instrument as before: instrument-unused.
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), readers(ledger([])).walking, split())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });

  it("split-memo pull: the payment landed at block 20, before the position, its mark still held: settled on it, an act found deciding before the position (read-status rule 16)", async () => {
    const pay = await pulled();
    const t = landed("pay", 20n, pay.raw, paidLogs(pay.raw));
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 40n), readers(ledger([t])).walking, split())).toMatchObject({ state: "settled", transaction: t.hash, position: 20n });
  });

  it("session v2: the opening never landed, its validBefore at or before the position's timestamp: before-position, never instrument-unused", async () => {
    const o = await openingV2(11n, T0 + 30n);
    expect(await sessionTempo.status(issuedAt(o.ref as never, 40n), readers(ledger([])).walking as never, session())).toEqual({ state: "failed", reason: "before-position", through: 100n, finality: "finalized", foreign: [] });
  });

  it("subscription: the key authorization never landed, its expiry at or before the position's timestamp: before-position, never instrument-unused", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 30n);
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 40n), readers(ledger([])).walking as never, session())).toEqual({ state: "failed", reason: "before-position", through: 100n, finality: "finalized", foreign: [] });
  });
});

describe("a receipt read by hash naming a block the walk read in an earlier call: held to that block's header, read again", () => {
  it("split-memo pull: the payment's receipt by hash states success at block 20 of a replaced chain, a block the first call walked: never settled on, unreadable", async () => {
    const pay = await pulled();
    const ref = { ...pay.ref, transaction: pay.hash };
    const walking = serving(readers(ledger([], heads(200n)), [], 1).walking, pay.hash, pay.raw);
    const first = await tempoSplitMemo.status(issuedAt(ref, 10n), walking, split());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { from: 11n } } });
    expect(searchOf(first).proof!.next).toBeGreaterThan(20n);
    // The next call's endpoint answers the payment's receipt from a block that consensus replaced.
    const stale = staleReceipt(walking, pay.hash, { status: 1, blockNumber: 20n, blockHash: replaced(20n), logs: paidLogs(pay.raw) });
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), stale, split({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(walking.members.asked).toContain("headers 20-20");
  });

  it("split-memo pull: the payment reverted at block 20, its honest receipt by hash held to block 20's header, read again: the walk moves on", async () => {
    const pay = await pulled();
    const t = landed("pay", 20n, pay.raw, [], 0);
    const ref = { ...pay.ref, transaction: t.hash };
    const { walking } = readers(ledger([t], heads(200n)), [], 1);
    const first = await tempoSplitMemo.status(issuedAt(ref, 10n), walking, split());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 73n } } });
    const second = await tempoSplitMemo.status(issuedAt(ref, 10n), walking, split({ search: searchOf(first) }));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 136n } } });
    expect(walking.members.asked).toContain("headers 20-20");
  });

  it("session v2: the opening's receipt by hash states success at block 20 of a replaced chain, a block the first call walked: never settled on, unreadable", async () => {
    const o = await openingV2(11n, T0 + 60n);
    const ref = { ...(o.ref as object), transaction: o.hash } as unknown as SessionRef;
    const walking = serving(readers(ledger([], heads(200n)), [], 1).walking, o.hash, o.raw);
    const first = await sessionTempo.status(issuedAt(ref as never, 10n), walking as never, session());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { from: 11n } } });
    expect(searchOf(first).proof!.next).toBeGreaterThan(20n);
    const stale = staleReceipt(walking, o.hash, { status: 1, blockNumber: 20n, blockHash: replaced(20n), logs: o.logs });
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), stale as never, session({ search: searchOf(first) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(walking.members.asked).toContain("headers 20-20");
  });
});

// A transaction the walk met is classed by what the walk read alone (eip155-block-walk rule 8): the receipt held whole to
// its block's header, and the signed bytes the walk read by its hash and held to it. Here the endpoint answers the act's
// signed bytes by its hash (`eth_getRawTransactionByHash`) at the walk's read, and with none after it, as a load-balanced
// endpoint whose other backend does not hold them yet; the listing leaves the act out, so the walk meets it. Before lcp
// 0.9.0's fix the Tempo reads read the bytes again by hash and classed the act by that answer: the split-memo charge's
// sender read from its body by hash and what it signed unshown, the session's opening of a type unshown, and the
// activation's search ended at it, history-gap.
describe("a transaction the walk met is classed by the signed bytes the walk held to its hash, never by a later answer by its hash", () => {
  /** `reader`, its signed bytes of `hash` by that hash answered at the first read and `null` after it. */
  function once<R extends { raw(tx: Hex): Promise<Hex | null> }>(reader: R, hash: Hex): R {
    let reads = 0;
    return { ...reader, raw: async (tx: Hex) => (tx.toLowerCase() === hash.toLowerCase() && reads++ > 0 ? null : reader.raw(tx)) };
  }

  it("split-memo pull: the payer's charge under another nonce, carrying H: settled, what it signed compared", async () => {
    const pay = await pulled();
    const retry = await pulled(NOW + 30);
    const t = landed("retry", 20n, retry.raw, paidLogs(retry.raw));
    const { walking } = readers(ledger([t]), [t.hash]);
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), once(walking, t.hash), split())).toMatchObject({ state: "settled", transaction: t.hash, presented: "no", signer: PAYER });
  });

  it("session v2: the payer's opening under another expiring nonce, carrying H: settled, what it signed compared", async () => {
    const presented = await openingV2(11n, T0 + 30n);
    const retry = await openingV2(12n, T0 + 60n);
    const t: LedgerTx = { hash: retry.hash, block: 20n, status: 1, from: PAYER, to: RESERVE, input: "0x", logs: retry.logs, raw: retry.raw };
    const { walking } = readers(ledger([t]), [t.hash]);
    expect(await sessionTempo.status(issuedAt(presented.ref as never, 10n), once(walking, t.hash) as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
  });

  it("subscription: the payer's activation of another key carrying H: settled", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 50n);
    const other = await signedKeyAuthorization(DEV_KEY, keyAuthorizationItems(CURRENCY, OTHER_KEY, [PAYEE], T0 + 90n, H));
    const raw = await activationTx(DEV_KEY, other.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 1, from: PAYER, to: null, input: "0x", logs: [witnessLog(PAYER)], raw };
    const { walking } = readers(ledger([t]), [t.hash]);
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), once(walking, t.hash) as never, session())).toMatchObject({ state: "settled", transaction: t.hash, presented: "no" });
  });
});

// A stale backend's log listing names, at block 25, a transaction no block of the range holds, as one a reorganisation
// replaced: another account's act carrying H, a foreign item, which the listing names; through a node that refuses the
// walk's reads, the walk moves nowhere, and the listing's answer, naming it, is `pending`, `search-incomplete`. The
// walk reads every block from 11 to 100 and meets none. Once the walk has read a range it is the search there
// (eip155-block-walk rule 8), and the listing's row is dropped. Before lcp 0.9.0's fix the row stood in the read the walk
// proved, and the answer named, as a foreign item, a transaction no block holds.
describe("the listing's row of a transaction no block the walk read holds is dropped: failed, instrument-unused, naming no foreign item", () => {
  /** Anvil's published development key #3: another account than the payer and the payee. */
  const THIRD_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6" as const;
  /** The walking reader over a range whose blocks hold none of `txs`, which its listing names. */
  const phantom = (txs: readonly LedgerTx[]) => walkingReader(readers(ledger(txs)).listing, { txs: [], latest: 100n });
  const named = (a: unknown, t: Hex): boolean => JSON.stringify(a, (_k, x) => (typeof x === "bigint" ? x.toString() : x)).toLowerCase().includes(t.slice(2).toLowerCase());

  it("split-memo pull: another account's charge, its receipt naming the payer's transfer carrying H", async () => {
    const pay = await pulled();
    const challenge = placed("pull");
    const raw = (await mppxPays(challenge, "pull", NOW + 30, THIRD_KEY)).credential.payload["signature"] as Hex;
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 25n, status: 1, from: PAYER, to: CURRENCY, input: "0x", logs: paidLogs(raw), raw };
    const listed = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), readers(ledger([t])).refusing, split());
    expect(listed).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(named(listed, t.hash)).toBe(true);
    const a = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), phantom([t]), split());
    expect(a).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });

  it("session v2: another account's opening, its log naming the payer, carrying H", async () => {
    const o = await openingV2(11n, T0 + 30n);
    const call = `${OPEN_V2_SELECTOR}${word(PAYEE).slice(2)}${word(ZERO).slice(2)}${word(CURRENCY).slice(2)}${uint(DEPOSIT).slice(2)}${H.slice(2)}${word(ZERO).slice(2)}` as Hex;
    const raw = await signed(THIRD_KEY, [[RESERVE, call]], EXPIRING_NONCE_KEY, 12n, T0 + 60n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 25n, status: 1, from: PAYER, to: RESERVE, input: "0x", logs: o.logs, raw };
    const listed = await sessionTempo.status(issuedAt(o.ref as never, 10n), readers(ledger([t])).refusing as never, session());
    expect(listed).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(named(listed, t.hash)).toBe(true);
    const a = await sessionTempo.status(issuedAt(o.ref as never, 10n), phantom([t]) as never, session());
    expect(a).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });

  it("subscription: another account's activation, its witness of H", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 50n);
    const third = privateKeyToAccount(THIRD_KEY).address.toLowerCase() as Hex;
    const ka = await signedKeyAuthorization(THIRD_KEY, keyAuthorizationItems(CURRENCY, OTHER_KEY, [PAYEE], T0 + 90n, H));
    const raw = await activationTx(THIRD_KEY, ka.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 25n, status: 1, from: third, to: null, input: "0x", logs: [witnessLog(third)], raw };
    const listed = await subscriptionTempo.status(issuedAt(a.ref as never, 10n), readers(ledger([t])).refusing as never, session());
    expect(listed).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(named(listed, t.hash)).toBe(true);
    const r = await subscriptionTempo.status(issuedAt(a.ref as never, 10n), phantom([t]) as never, session());
    expect(r).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });
});

// The position a Tempo read starts from is the one the challenge states as issued, which `reference` puts in the
// reference (read-status rule 4): a caller that still writes `after` into its query at run time changes nothing. On an
// empty ledger, a read from the position at issue, block 10, walks the blocks and proves the instrument never landed;
// one with no position keeps its listing, which proves no absence.
describe("the position a Tempo read starts from is the reference's, never an after the caller writes into the query", () => {
  const withAfter = (q: unknown, after: bigint) => ({ ...(q as object), after }) as never;

  it("split-memo pull", async () => {
    const pay = await pulled();
    const { walking } = readers(ledger([]));
    const asIssued = await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, split());
    expect(asIssued).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
    expect(await tempoSplitMemo.status(issuedAt(pay.ref, 10n), walking, withAfter(split(), 500n))).toEqual(asIssued);
    const none = await tempoSplitMemo.status(pay.ref, walking, split());
    expect(none).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(await tempoSplitMemo.status(pay.ref, walking, withAfter(split(), 10n))).toEqual(none);
  });

  it("session/tempo", async () => {
    const o = await openingV2(11n, T0 + 30n);
    const { walking } = readers(ledger([]));
    const asIssued = await sessionTempo.status(issuedAt(o.ref as never, 10n), walking as never, session());
    expect(asIssued).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
    expect(await sessionTempo.status(issuedAt(o.ref as never, 10n), walking as never, withAfter(session(), 500n))).toEqual(asIssued);
    const none = await sessionTempo.status(o.ref as never, walking as never, session());
    expect(none).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(await sessionTempo.status(o.ref as never, walking as never, withAfter(session(), 10n))).toEqual(none);
  });

  it("subscription/tempo", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 50n);
    const { walking } = readers(ledger([]));
    const asIssued = await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, session());
    expect(asIssued).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), walking as never, withAfter(session(), 500n))).toEqual(asIssued);
    const none = await subscriptionTempo.status(a.ref as never, walking as never, session());
    expect(none).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(await subscriptionTempo.status(a.ref as never, walking as never, withAfter(session(), 10n))).toEqual(none);
  });
});

// ── The position at issue held to the chain, and the walk's fixed end, on every Tempo read.

/** Each Tempo read of a payment presented that never landed, its bound passed, its position at issue block 10. */
const TEMPO_READS = [
  {
    id: "mpp/charge/tempo/split-memo",
    ref: async () => (await pulled()).ref as object,
    status: (ref: object, reader: object, search?: EvmCursor) => tempoSplitMemo.status(ref as never, reader as never, split(search === undefined ? {} : { search })),
  },
  {
    id: "mpp/session/tempo",
    ref: async () => (await openingV2(11n, T0 + 30n)).ref as object,
    status: (ref: object, reader: object, search?: EvmCursor) => sessionTempo.status(ref as never, reader as never, session(search === undefined ? {} : { search })),
  },
  {
    id: "mpp/subscription/tempo",
    ref: async () => (await authorization(ACCESS_KEY, T0 + 30n)).ref as object,
    status: (ref: object, reader: object, search?: EvmCursor) => subscriptionTempo.status(ref as never, reader as never, session(search === undefined ? {} : { search })),
  },
] as const;

describe.each(TEMPO_READS.map((r) => [r.id, r] as const))("%s: the position at issue held to the chain by its block's hash", (_, r) => {
  const POSITION_MISMATCH = { state: "unreadable", reason: "position-mismatch", foreign: [] };

  it("under another hash: position-mismatch, through a node that refuses the walk's reads and through a reader that walks, never failed, no header read", async () => {
    const ref = { ...(await r.ref()), position: atIssueElsewhere(10n) };
    const { refusing, walking } = readers(ledger([]));
    expect(await r.status(ref, refusing)).toEqual(POSITION_MISMATCH);
    expect(await r.status(ref, walking)).toEqual(POSITION_MISMATCH);
    expect(walking.members.asked.filter((a) => a.startsWith("headers"))).toEqual([]);
    // Under the block's own hash, the same read is failed.
    expect(await r.status(issuedAt(await r.ref(), 10n), walking)).toMatchObject({ state: "failed", reason: "instrument-unused", through: 100n });
  });

  it("the pages are read from the block after the position, whose own block is none of the search's", async () => {
    const { refusing } = readers(ledger([]));
    const from: bigint[] = [];
    const watched = { ...refusing, logs: async (f: Parameters<typeof refusing.logs>[0]) => (from.push(f.fromBlock), refusing.logs(f)) };
    await r.status(issuedAt(await r.ref(), 10n), watched);
    expect([...new Set(from)]).toEqual([11n]);
  });

  it("a chain that makes blocks faster than the reader serves them: the walk reads to the first call's head, failed, through it", async () => {
    const h = heads(200n);
    const { walking } = readers(ledger([], h), [], 1);
    const ref = issuedAt(await r.ref(), 10n);
    let search: EvmCursor | undefined;
    const nexts: bigint[] = [];
    for (let call = 0; call < 10; call++) {
      const a = await r.status(ref, walking, search);
      if (a.state !== "pending") {
        expect(a).toMatchObject({ state: "failed", reason: "instrument-unused", through: 200n });
        break;
      }
      expect(a).toMatchObject({ reason: "search-incomplete", rangeLeft: true, search: { proof: { end: 200n } } });
      search = searchOf(a);
      nexts.push(search.proof!.next);
      const latest = h.latest + 100n;
      Object.assign(h, { latest, safe: latest, finalized: latest });
    }
    expect(nexts).toEqual([74n, 137n, 200n]);
  });
});

// The lapse reading takes the position's block as the read's first read of the chain showed it in the call, held to the
// position by its hash, and reads it nowhere again. Before lcp 0.9.0's fix round it read the block again once the answer
// was failed: a load-balanced endpoint could answer that read under another hash, and a node that no longer held the
// block answered unreadable, history-gap, a read that rested nothing on it.
describe("a position at issue past the instrument's lapse, its block read once", () => {
  it("subscription: failed, before-position, the position's block read once", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 30n);
    const { walking } = readers(ledger([]));
    let reads = 0;
    const counted = { ...walking, block: async (at: Parameters<typeof walking.block>[0]) => (at === 60n && reads++, walking.block(at)) };
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 60n), counted as never, session())).toEqual({ state: "failed", reason: "before-position", through: 100n, finality: "finalized", foreign: [] });
    expect(reads).toBe(1);
  });
  it("subscription, through a node that no longer serves the position's block by its number: failed, instrument-unused, never unreadable", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 30n);
    const { walking } = readers(ledger([]));
    const pruned = { ...walking, block: async (at: Parameters<typeof walking.block>[0]) => (at === 60n ? Promise.reject(new ReaderError("history")) : walking.block(at)) };
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 60n), pruned as never, session())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });
});

describe("mpp/subscription/tempo, through an endpoint that does not serve the position's block by its number", () => {
  it("the walk, which reads that block's header, holds it: position-mismatch, never failed", async () => {
    const ref = { ...((await authorization(ACCESS_KEY, T0 + 30n)).ref as object), position: atIssueElsewhere(10n) };
    const { walking } = readers(ledger([]));
    const unserved = { ...walking, block: async (at: Parameters<typeof walking.block>[0]) => (at === 10n ? Promise.reject(new ReaderError("history")) : walking.block(at)) };
    expect(await subscriptionTempo.status(ref as never, unserved as never, session())).toEqual({ state: "unreadable", reason: "position-mismatch", foreign: [] });
    expect(walking.members.asked.filter((a) => a.startsWith("headers"))).toEqual(["headers 10-100"]);
  });
});

// ── lcp 0.9.0's fix round on the Tempo reads: the search's end (rule 13), the acts a position carries, the pages beside
// the walk, and the walk to the consumer.

describe.each(TEMPO_READS.map((r) => [r.id, r] as const))("%s: the walk's position and the position at issue", (_, r) => {
  it("the walk's position is bound to the hash: carried to a reference stating the same block under another, unparseable", async () => {
    const { walking } = readers(ledger([], heads(200n)), [], 1);
    const first = await r.status(issuedAt(await r.ref(), 10n), walking);
    expect(first).toMatchObject({ state: "pending", search: { proof: { next: 74n } } });
    expect(await r.status({ ...(await r.ref()), position: atIssueElsewhere(10n) }, walking, searchOf(first))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("through an endpoint whose first read of the position's block by its number fails, under another hash: the walk holds it, position-mismatch, never failed", async () => {
    const { walking } = readers(ledger([]));
    let first = true;
    const unserved = {
      ...walking,
      block: async (at: Parameters<typeof walking.block>[0]) => (at === 10n && first ? ((first = false), Promise.reject(new ReaderError("history"))) : walking.block(at)),
    };
    expect(await r.status({ ...(await r.ref()), position: atIssueElsewhere(10n) }, unserved)).toEqual({ state: "unreadable", reason: "position-mismatch", foreign: [] });
  });

  // Before lcp 0.9.0's fix round a refused first page ended the read, and the walk, which needs no logs, never began.
  it("an endpoint that refuses every page of logs: the walk begins all the same, failed, through the final head", async () => {
    const { walking } = readers(ledger([], heads(90n, 100n)));
    const refused = { ...walking, logs: () => Promise.reject(new ReaderError("transport", "an address is required")) };
    expect(await r.status(issuedAt(await r.ref(), 10n), refused)).toMatchObject({ state: "failed", reason: "instrument-unused", through: 90n });
  });
});

// An act named above the final head is carried by the position and read first by the next call (rule 4). Before lcp
// 0.9.0's fix round the next call, its backend one block behind the act, answered failed, instrument-unused, through 99.
describe("mpp/charge/tempo/split-memo: an act named above the final head, the next call's backend behind it", () => {
  it("never failed, and a later call settles on it", async () => {
    const pay = await pulled();
    const retry = await pulled(NOW + 60);
    const t = landed("retry", 100n, retry.raw, paidLogs(retry.raw));
    const at = (final: bigint, latest: bigint) => readers(ledger([t], heads(final, latest))).walking;
    const ref = issuedAt(pay.ref, 10n);
    const one = await tempoSplitMemo.status(ref, at(99n, 100n), split());
    expect(one).toMatchObject({ state: "pending", reason: "below-mark", transaction: t.hash, search: { acts: [{ transaction: t.hash, block: 100n }] } });
    const two = await tempoSplitMemo.status(ref, at(99n, 99n), split({ search: searchOf(one) }));
    expect(two).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(await tempoSplitMemo.status(ref, at(200n, 200n), split({ search: searchOf(two) }))).toMatchObject({ state: "settled", transaction: t.hash });
  });
});

// A walk read whole to its end that cannot answer failed keeps looking above it by the pages beside it (rule 3). Before
// lcp 0.9.0's fix round the walk replaced the pages and stopped at its end: the payer's new activation was never found.
describe("mpp/subscription/tempo: a reverted activation that proves no absence, then the payer's activation of another key above the walk's end", () => {
  it("the pages beside the walk find it: settled", async () => {
    const a = await authorization(ACCESS_KEY, T0 + 500n);
    const raw = await activationTx(DEV_KEY, a.ka.item, 300_000n);
    const t: LedgerTx = { hash: keccak256(raw) as Hex, block: 20n, status: 0, from: PAYER, to: null, input: "0x", logs: revertedActivationLogs(PAYER, ACCESS_KEY, T0 + 500n), raw };
    const other = await signedKeyAuthorization(DEV_KEY, keyAuthorizationItems(CURRENCY, OTHER_KEY, [PAYEE], T0 + 900n, H));
    const raw2 = await activationTx(DEV_KEY, other.item, 300_000n);
    const t2: LedgerTx = { hash: keccak256(raw2) as Hex, block: 150n, status: 1, from: PAYER, to: null, input: "0x", logs: [witnessLog(PAYER)], raw: raw2 };
    const keys = [{ account: PAYER, keyId: ACCESS_KEY, from: 20n, revoked: 20n }];
    const at = (n: bigint) => tempoWalking(ledger([t, t2], heads(n), { keys } as never));
    const one = await subscriptionTempo.status(issuedAt(a.ref as never, 10n), at(100n) as never, session());
    expect(one).toMatchObject({ state: "pending", search: { proof: { next: 101n, end: 100n } } });
    expect(await subscriptionTempo.status(issuedAt(a.ref as never, 10n), at(200n) as never, session({ search: searchOf(one) }))).toMatchObject({ state: "settled", transaction: t2.hash });
  });
});

// The walk to the consumer begins only from a block at or below the final head (rule 6). Before lcp 0.9.0's fix round it
// closed on block 20, above the final head 15, and was answered as given after a reorganisation moved the payment to 21:
// pending, search-incomplete, at every later call.
describe("mpp/charge/tempo/split-memo: the value read consumed above the final head alone, its transaction left out of the listing", () => {
  it("no walk to the consumer from there; once final, the block walk finds the payment where a reorganisation moved it: settled", async () => {
    const pay = await pulled();
    const ref = issuedAt(pay.ref, 10n);
    const at = (block: bigint, final: bigint, latest: bigint) => {
      const t = landed("paid", block, pay.raw, paidLogs(pay.raw));
      return readers(ledger([t], heads(final, latest)), [t.hash]).walking;
    };
    const one = await tempoSplitMemo.status(ref, { ...at(20n, 15n, 20n), blockTransactions: async () => [] }, split());
    expect(one).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(searchOf(one).walk).toBeUndefined();
    let a = one;
    for (let call = 0; call < 3 && a.state === "pending"; call++) a = await tempoSplitMemo.status(ref, at(21n, 50n, 50n), split({ search: searchOf(a) }));
    expect(a).toMatchObject({ state: "settled", position: 21n });
  });
});
