// A transaction a Tempo read classes by its receipt read by its hash, the block walk not having met it (the profile
// eip155-block-walk, rule 8), on `mpp/charge/tempo/split-memo`, `mpp/session/tempo` and `mpp/subscription/tempo`: the
// payment, opening or activation presented never landed, and the endpoint answers its receipt by hash from a block that
// consensus replaced, or edited. Before lcp 0.9.0's fix the Tempo reads held such a receipt to the value's read only by
// leaving the search not whole, which no `settled` and no `before-position` waits on: a receipt stating success at a final
// block answered `settled` while the value read unconsumed there; one in a block the walk read under the walk's own hash
// answered `settled`; and one below the position given answered `failed`, `before-position`. The receipt is now held to
// what the call read of the chain, as on every EVM pairing the walk serves, and one that does not hold decides nothing.
// On constructed ledgers (test/eip155-tempo-mpp-tempo-ledger.ts, one block a second) with their blocks
// (test/evm-blocks.ts): the split-memo payment is stock `mppx` 0.22.10's, signed through the vectors' oracle
// (test/eip155-tempo-mpp-split-oracle.ts) with Anvil's published development key #0; the opening and the activation are
// `0x76` transactions signed here with the same key.
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmCursor, type EvmLog, type EvmReceipt } from "../src/evm.js";
import { TRANSFER_TOPIC } from "../src/internal/evm.js";
import { EXPIRING_NONCE_KEY, tempoValueOf } from "../src/internal/tempo-nonce.js";
import { KEY_AUTHORIZED_TOPIC } from "../src/internal/tempo.js";
import { tempoSplitMemo, type TempoSplitQuery, type TempoSplitRef } from "../src/mpp-tempo.js";
import { sessionTempo, subscriptionTempo, type SessionRef } from "../src/mpp.js";
import { CHANNEL_OPENED_V2_TOPIC, expiringNonceHash, KEY_AUTHORIZATION_WITNESS_TOPIC, OPEN_V2_SELECTOR, TIP20_CHANNEL_RESERVE, tempoChannelId, TRANSFER_WITH_MEMO_TOPIC } from "../src/tempo.js";
import { tempoLedgerReader, type TempoLedgerSpec } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, viemRead, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";
import { blockHash, issuedAt, walkingReader, type Blocks } from "./evm-blocks.js";
import { activationTx, keyAuthorizationItems, signed, signedKeyAuthorization } from "./read-kit/forms/eip155-tempo-mpp-tempo.js";

const PAYEE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const PAYER = privateKeyToAccount(DEV_KEY).address.toLowerCase() as Hex;
const PAYEE = privateKeyToAccount(PAYEE_KEY).address.toLowerCase() as Hex;
const CURRENCY = "0x20c0000000000000000000000000000000000000" as const;
const NETWORK = "eip155:42431";
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const T0 = BigInt(NOW);
const timestamp = (b: bigint): bigint => T0 + b;
const heads = (final: bigint, latest = final) => ({ latest, safe: final, finalized: final });
const ledger = (h = heads(100n)): TempoLedgerSpec => ({ network: NETWORK, heads: h, txs: [], timestamp });
const split = (extra: Partial<TempoSplitQuery> = {}): TempoSplitQuery => ({ act: "payment", finality: "finalized", ...extra });
const session = (extra: Record<string, unknown> = {}) => ({ act: "payment", finality: "finalized", ...extra }) as never;
const searchOf = (a: unknown): EvmCursor => (a as { search: EvmCursor }).search;
/** The hash of block `n` as the walk reads it, and one of a block a reorganisation replaced. */
const canonical = (n: bigint): Hex => blockHash({ txs: [], latest: 0n }, n);
const replaced = (n: bigint): Hex => `0xdead${n.toString(16).padStart(60, "0")}` as Hex;

/** The stock client's pull payment, signed at NOW, its bytes and its reference. */
async function pulled(): Promise<{ raw: Hex; hash: Hex; ref: TempoSplitRef }> {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "charge",
    expires: "2026-09-21T14:18:20Z",
    request: b64({ amount: "10000", currency: CURRENCY, recipient: PAYEE, methodDetails: { chainId: 42431, feePayer: false, supportedModes: ["pull"] } }),
  } as WireChallenge;
  const challenge = (tempoSplitMemo.advertise([offer] as never, H as never, "https://seller.example/atr", offer as never, 0) as unknown as WireChallenge[])[0]!;
  const paid = await mppxPays(challenge, "pull", NOW, DEV_KEY);
  const raw = paid.credential.payload["signature"] as Hex;
  const ref = await tempoSplitMemo.reference(paid.credential as never, challenge as never);
  if ("refused" in ref) throw new Error(ref.code);
  return { raw, hash: keccak256(raw) as Hex, ref };
}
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

const RESERVE = TIP20_CHANNEL_RESERVE;
const ZERO = "0x0000000000000000000000000000000000000000" as Hex;
const DEPOSIT = 10_000_000n;
/** A v2 opening the payer signs under the expiring nonce 11, its salt H, valid before `validBefore`, and its logs. */
async function openingV2(validBefore: bigint) {
  const call = `${OPEN_V2_SELECTOR}${word(PAYEE).slice(2)}${word(ZERO).slice(2)}${word(CURRENCY).slice(2)}${uint(DEPOSIT).slice(2)}${H.slice(2)}${word(ZERO).slice(2)}` as Hex;
  const raw = await signed(DEV_KEY, [[RESERVE, call]], EXPIRING_NONCE_KEY, 11n, validBefore);
  const wire = Buffer.from(raw.slice(2), "hex");
  const v = tempoValueOf(wire)!;
  const nonceHash = expiringNonceHash(wire, PAYER) as Hex;
  const channel = tempoChannelId({ payer: PAYER, payee: PAYEE, operator: ZERO, token: CURRENCY, salt: H, authorizedSigner: ZERO, expiringNonceHash: nonceHash, escrow: RESERVE, chainId: 42431 }) as Hex;
  const opened: EvmLog = {
    address: RESERVE,
    topics: [CHANNEL_OPENED_V2_TOPIC, channel, word(PAYER), word(PAYEE)],
    data: `0x${[ZERO, CURRENCY, ZERO].map((a) => word(a).slice(2)).join("")}${H.slice(2)}${nonceHash.slice(2)}${uint(DEPOSIT).slice(2)}` as Hex,
  };
  const ref = {
    network: NETWORK,
    payee: PAYEE,
    opened: { address: RESERVE, version: "v2", channel, h: H, chainId: 42431 },
    payer: PAYER,
    signed: v.signed,
    nonce: { key: v.key.toString(), value: v.nonce.toString() },
    validBefore: validBefore.toString(),
  } as unknown as SessionRef;
  return { raw, hash: keccak256(raw) as Hex, ref, logs: [...transferLogs(PAYER, RESERVE, DEPOSIT), opened] };
}

const KEYCHAIN = "0xaaaaaaaa00000000000000000000000000000000" as Hex;
const ACCESS_KEY = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
/** The key authorization presented, for ACCESS_KEY, its expiry `expiry`, its witness H; its activation and that one's logs. */
async function activation(expiry: bigint) {
  const ka = await signedKeyAuthorization(DEV_KEY, keyAuthorizationItems(CURRENCY, ACCESS_KEY, [PAYEE], expiry, H));
  const ref = {
    network: NETWORK,
    payee: PAYEE,
    bindingLog: { address: KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: H },
    accessKey: { keyId: ACCESS_KEY, token: CURRENCY, to: H, expiry: expiry.toString() },
    payer: PAYER,
    signed: keccak256(ka.bytes) as Hex,
  } as unknown as SessionRef;
  const raw = await activationTx(DEV_KEY, ka.item, 300_000n);
  const logs: EvmLog[] = [
    { address: KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC, word(PAYER), H], data: "0x" },
    { address: KEYCHAIN, topics: [KEY_AUTHORIZED_TOPIC, word(PAYER), word(ACCESS_KEY)], data: `0x${uint(0n).slice(2)}${uint(expiry).slice(2)}` as Hex },
  ];
  return { ref, raw, hash: keccak256(raw) as Hex, logs };
}

/**
 * A walking reader over a ledger whose blocks hold no transaction, answering for `tx` by its hash its signed bytes `raw`,
 * as a node that holds it in its pool does, and the receipt `stale()` gives, `null` where it gives none.
 */
function stale(spec: TempoLedgerSpec, tx: Hex, raw: Hex, at: () => Omit<EvmReceipt, "transactionHash"> | null, blocks: Omit<Blocks, "txs" | "latest"> = {}) {
  const r = walkingReader(tempoLedgerReader(spec), Object.assign(blocks, { txs: spec.txs, latest: spec.heads.latest }) as Blocks);
  const is = (h: Hex): boolean => h.toLowerCase() === tx.toLowerCase();
  return {
    ...r,
    receipt: async (h: Hex) => {
      if (!is(h)) return r.receipt(h);
      const s = at();
      return s === null ? null : { transactionHash: tx, ...s };
    },
    raw: async (h: Hex) => (is(h) ? raw : r.raw(h)),
  };
}
/** A succeeded receipt at block `n` under the block hash `hash`, its first transaction. */
const succeeded = (logs: readonly EvmLog[], n: bigint, hash: Hex) => ({ status: 1 as const, blockNumber: n, blockHash: hash, transactionIndex: 0, logs });

describe("a receipt by hash stating success at a final block, the value unconsumed there: never settled", () => {
  it("split-memo pull: the payment presented never landed and can still land; by hash, succeeded at block 12: pending, instrument-live", async () => {
    const pay = await pulled();
    expect(T0 + 15n).toBeLessThan(BigInt(pay.ref.validBefore!));
    const r = stale(ledger(heads(15n)), pay.hash, pay.raw, () => succeeded(paidLogs(pay.raw), 12n, canonical(12n)));
    expect(await tempoSplitMemo.status(issuedAt({ ...pay.ref, transaction: pay.hash }, 10n), r, split())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("session v2: the opening never landed and can still land; by hash, succeeded at block 12: pending, instrument-live", async () => {
    const o = await openingV2(T0 + 60n);
    const r = stale(ledger(heads(15n)), o.hash, o.raw, () => succeeded(o.logs, 12n, canonical(12n)));
    const ref = { ...(o.ref as object), transaction: o.hash } as unknown as SessionRef;
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), r as never, session())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("subscription: the activation never landed and can still land, the key's slot unregistered; by hash, succeeded at block 12: pending, instrument-live", async () => {
    const a = await activation(T0 + 500n);
    const r = stale(ledger(heads(15n)), a.hash, a.raw, () => succeeded(a.logs, 12n, canonical(12n)));
    const ref = { ...(a.ref as object), transaction: a.hash } as unknown as SessionRef;
    expect(await subscriptionTempo.status(issuedAt(ref as never, 10n), r as never, session())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });
});

describe("split-memo pull: a receipt by hash stating success at block 30, which the walk carried into the call reads", () => {
  it.each(["walk's", "replaced"] as const)("under the %s block hash: the walk held at block 30, out of the reader's form; never settled", async (which) => {
    const pay = await pulled();
    let answer = false;
    // The first call's walk reads blocks 11 to 19, then the endpoint refuses its page from block 20.
    const blocks: Omit<Blocks, "txs" | "latest"> & { headersFault?: Blocks["headersFault"] } = { headersFault: { from: 20n, error: () => new ReaderError("transport", "rate limited") } };
    const base = stale(ledger(), pay.hash, pay.raw, () => (answer ? succeeded(paidLogs(pay.raw), 30n, which === "replaced" ? replaced(30n) : canonical(30n)) : null), blocks);
    const reader = { ...base, headers: async (from: bigint, to: bigint) => (from === 10n ? (await base.headers(from, to)).slice(0, 10) : base.headers(from, to)) };
    const ref = { ...pay.ref, transaction: pay.hash };
    const first = await tempoSplitMemo.status(issuedAt(ref, 10n), reader, split());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 20n } } });
    delete blocks.headersFault;
    answer = true;
    const second = await tempoSplitMemo.status(issuedAt(ref, 10n), reader, split({ search: searchOf(first) }));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 30n } } });
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), reader, split({ search: searchOf(second) }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

describe("a receipt by hash stating success below the position given, the value unconsumed: never failed, before-position", () => {
  it("split-memo pull, the payment can still land: pending, instrument-live; its validBefore passed: the walk and the value prove it unused, failed, instrument-unused", async () => {
    const pay = await pulled();
    const ref = { ...pay.ref, transaction: pay.hash };
    const live = stale(ledger(heads(15n)), pay.hash, pay.raw, () => succeeded(paidLogs(pay.raw), 5n, canonical(5n)));
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), live, split())).toMatchObject({ state: "pending", reason: "instrument-live" });
    const lapsed = stale(ledger(heads(100n)), pay.hash, pay.raw, () => succeeded(paidLogs(pay.raw), 5n, canonical(5n)));
    expect(await tempoSplitMemo.status(issuedAt(ref, 10n), lapsed, split())).toEqual({ state: "failed", reason: "instrument-unused", through: 100n, finality: "finalized", foreign: [] });
  });

  it("session v2, the opening can still land: pending, instrument-live", async () => {
    const o = await openingV2(T0 + 60n);
    const r = stale(ledger(heads(15n)), o.hash, o.raw, () => succeeded(o.logs, 5n, canonical(5n)));
    const ref = { ...(o.ref as object), transaction: o.hash } as unknown as SessionRef;
    expect(await sessionTempo.status(issuedAt(ref as never, 10n), r as never, session())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("subscription, the activation can still land: pending, instrument-live", async () => {
    const a = await activation(T0 + 500n);
    const r = stale(ledger(heads(15n)), a.hash, a.raw, () => succeeded(a.logs, 5n, canonical(5n)));
    const ref = { ...(a.ref as object), transaction: a.hash } as unknown as SessionRef;
    expect(await subscriptionTempo.status(issuedAt(ref as never, 10n), r as never, session())).toMatchObject({ state: "pending", reason: "instrument-live" });
  });
});

describe("a receipt by hash stating success above the latest head the call read: decides nothing", () => {
  it("split-memo pull, the payment can still land; by hash, succeeded at block 20, the latest head 15: pending, instrument-live, naming no transaction", async () => {
    const pay = await pulled();
    const r = stale(ledger(heads(15n)), pay.hash, pay.raw, () => succeeded(paidLogs(pay.raw), 20n, replaced(20n)));
    const a = await tempoSplitMemo.status(issuedAt({ ...pay.ref, transaction: pay.hash }, 10n), r, split());
    expect(a).toMatchObject({ state: "pending", reason: "instrument-live" });
    expect(a).not.toHaveProperty("transaction");
  });
});
