// A Tempo read that fetches a transaction's signed bytes by its hash (`eth_getRawTransactionByHash`) holds them to that
// hash: a node names a transaction by keccak256 of its signed bytes, of every form a chain holds (tempoxyz/tempo
// `tempo/v1.19.3` `crates/primitives/src/transaction/tt_signed.rs:103-105`, `:273-278`). An endpoint, a proxy or a batched
// JSON-RPC answer matched to another request's id can answer another transaction's bytes, and read as the one asked
// they make another transaction's sender, nonce, key authorization or open call that transaction's: the payment
// presented settled where it never landed, or another transaction named as the one that took a value. Such bytes are
// out of the reader's form, `unparseable` (read-status rule 19), in each of the five reads that fetch them: the
// split-memo charge's read of a transaction whole, the session opening's, the activation's, and the walks to the
// transaction that took a nonce value or registered a key slot, which read on past it in its block. Each ledger below is
// a constructed Tempo ledger (eip155-tempo-mpp-tempo-ledger.ts) whose endpoint answers one transaction's real signed
// bytes under another real transaction's hash; the transactions are `0x76` transactions signed here with Anvil's
// published development keys, and on the split-memo charge stock `mppx` 0.22.10's, through the vectors' oracle
// (eip155-tempo-mpp-split-oracle.ts).
import { concat, keccak256, toHex, toRlp } from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { bytesOf, type Hex } from "../src/evm-abi.js";
import type { EvmLog } from "../src/evm.js";
import { TRANSFER_TOPIC } from "../src/internal/evm.js";
import { slotConsumer, type KeySlot } from "../src/internal/tempo-key-slot.js";
import { consumerOf, tempoValueOf, type TempoSearchReader } from "../src/internal/tempo-nonce.js";
import { tempoSplitMemo, type TempoSplitRef } from "../src/mpp-tempo.js";
import { evmChannelId, sessionTempo, subscriptionTempo, type SessionRef } from "../src/mpp.js";
import { CHANNEL_OPENED_V1_TOPIC, KEY_AUTHORIZATION_WITNESS_TOPIC, OPEN_V1_SELECTOR, TRANSFER_WITH_MEMO_TOPIC } from "../src/tempo.js";
import type { LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { tempoLedgerReader, type TempoLedgerSpec } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, viemRead, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";

// Anvil's published development keys #0, #1 and #2: the payer, the option's payee and another account.
const PAYER_KEY = DEV_KEY;
const PAYEE_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const OTHER_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const PAYER = privateKeyToAccount(PAYER_KEY).address.toLowerCase() as Hex;
const PAYEE = privateKeyToAccount(PAYEE_KEY).address.toLowerCase() as Hex;
const OTHER = privateKeyToAccount(OTHER_KEY).address.toLowerCase() as Hex;
const CHAIN = 42431;
const NETWORK = `eip155:${CHAIN}` as const;
/** pathUSD, Tempo's TIP-20 at its fixed address. */
const TOKEN = "0x20c0000000000000000000000000000000000000" as Hex;
const H2 = "0x88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589" as Hex;
/** The 2D nonce lane the payer signs under. */
const LANE = 7n;
const HEADS = { latest: 30n, safe: 30n, finalized: 30n };
const FINAL = { act: "payment", finality: "finalized" } as const;

const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
const uint = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const num = (n: bigint): Hex => (n === 0n ? "0x" : toHex(n));

/**
 * A signed `0x76` transaction on chain 42431: its calls, nonce `nonce` of 2D lane `lane`, `validBefore` where given,
 * and a key authorization (item 13) where given; `gas` tells two contents apart.
 */
async function signed(key: Hex, calls: readonly [Hex, Hex][], o: { lane?: bigint; validBefore?: bigint; gas?: bigint; keyAuthorization?: unknown[] } = {}): Promise<Hex> {
  const fields = [
    num(BigInt(CHAIN)), num(1n), num(2n), num(o.gas ?? 200_000n), calls.map(([to, data]) => [to, "0x", data]), [], num(o.lane ?? LANE), "0x",
    o.validBefore === undefined ? "0x" : num(o.validBefore), "0x", "0x", "0x", [],
    ...(o.keyAuthorization === undefined ? [] : [o.keyAuthorization]),
  ];
  const s = await sign({ hash: keccak256(concat(["0x76", toRlp(fields as never)])), privateKey: key });
  return concat(["0x76", toRlp([...fields, concat([s.r, s.s, toHex(Number(s.v), { size: 1 })])] as never)]) as Hex;
}

/** A transaction on the ledger, named by keccak256 of its own signed bytes. */
const landed = (raw: Hex, block: bigint, from: Hex, logs: readonly EvmLog[] = [], status: 0 | 1 = 1): LedgerTx => ({
  hash: keccak256(raw),
  block,
  status,
  from,
  to: TOKEN,
  input: "0x",
  logs,
  raw,
});

/** The ledger's reader, its endpoint answering the signed bytes `bytes` for the transaction `under`. */
function serving(spec: TempoLedgerSpec, under: Hex, bytes: Hex): TempoSearchReader & { readonly calls: string[] } {
  const base = tempoLedgerReader(spec);
  return { ...base, raw: async (tx: Hex) => (tx.toLowerCase() === under.toLowerCase() ? bytes : base.raw(tx)) };
}

describe("the walk to the transaction that took a nonce value (consumerOf)", () => {
  it("reads on past a transaction whose bytes the endpoint answers another's, unparseable, and finds the one that took the value", async () => {
    const payment = await signed(PAYER_KEY, [[TOKEN, "0x"]]);
    const another = await signed(OTHER_KEY, [[TOKEN, "0x"]]);
    const v = tempoValueOf(bytesOf(payment)!)!;
    // Block 3 lists another account's transaction first, then the payer's that took the value; the endpoint answers the
    // payer's bytes for the first.
    const both = serving({ network: NETWORK, heads: HEADS, txs: [landed(another, 3n, OTHER), landed(payment, 3n, PAYER)] }, keccak256(another), payment);
    expect(await consumerOf(v, both, 5n)).toEqual({ walk: { of: "nonce", consumed: 3n, unconsumed: 2n, tx: 1 }, transaction: keccak256(payment) });
    // A block that lists only the other: the walk ends at it, unparseable, which the next call reads again; never the
    // transaction that took the value.
    const alone = serving(
      { network: NETWORK, heads: HEADS, txs: [landed(another, 3n, OTHER)], consumed: [{ value: v, from: 3n }] },
      keccak256(another),
      payment,
    );
    expect(await consumerOf(v, alone, 5n)).toEqual({ walk: { of: "nonce", consumed: 3n, unconsumed: 2n }, why: "unparseable" });
  });
});

// ── The account keychain: a key authorization for the access key, and the activation that carries it.

const KEYCHAIN = "0xaaaaaaaa00000000000000000000000000000000" as Hex;
const TRANSFER_WITH_MEMO_SELECTOR = "0x95777d59" as Hex;
/** The access key the challenge issues, and another key. */
const ACCESS_KEY = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
const ANOTHER_KEY = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" as Hex;

/** A key authorization signed by `key`, for `keyId`, letting it pay the payee in `TOKEN`, with `witness`. */
async function keyAuthorization(key: Hex, keyId: Hex, witness: Hex): Promise<{ item: unknown[]; bytes: Hex }> {
  const items = [num(BigInt(CHAIN)), "0x", keyId, num(1_900_000_000n), [[TOKEN, num(10_000_000n), num(2_592_000n)]], [[TOKEN, [[TRANSFER_WITH_MEMO_SELECTOR, [PAYEE]]]]], witness];
  const s = await sign({ hash: keccak256(toRlp(items as never)), privateKey: key });
  const item = [items, concat([s.r, s.s, toHex(Number(s.v), { size: 1 })])];
  return { item, bytes: toRlp(item as never) as Hex };
}

describe("the walk to the transaction that registered a key slot (slotConsumer)", () => {
  it("reads on past a transaction whose bytes the endpoint answers another's, unparseable, and finds the one that registered the key", async () => {
    const slot: KeySlot = { account: PAYER, keyId: ACCESS_KEY, expiry: null, witness: H };
    // The payer's activation carries the key authorization with another witness, so that no witness log carries H.
    const activation = await signed(PAYER_KEY, [], { keyAuthorization: (await keyAuthorization(PAYER_KEY, ACCESS_KEY, H2)).item });
    const another = await signed(OTHER_KEY, [[TOKEN, "0x"]]);
    const both = serving({ network: NETWORK, heads: HEADS, txs: [landed(another, 3n, OTHER), landed(activation, 3n, PAYER)] }, keccak256(another), activation);
    expect(await slotConsumer(slot, both, 5n)).toEqual({
      walk: { of: "slot", consumed: 3n, unconsumed: 2n, tx: 1 },
      undecoded: [],
      transaction: keccak256(activation),
      sender: PAYER,
    });
    const alone = serving(
      { network: NETWORK, heads: HEADS, txs: [landed(another, 3n, OTHER)], keys: [{ account: PAYER, keyId: ACCESS_KEY, from: 3n }] },
      keccak256(another),
      activation,
    );
    expect(await slotConsumer(slot, alone, 5n)).toEqual({ walk: { of: "slot", consumed: 3n, unconsumed: 2n }, undecoded: [], why: "unparseable" });
  });
});

describe("mpp/subscription/tempo: the activation read whole", () => {
  it("never settles on a transaction whose bytes the endpoint answers the presented activation's", async () => {
    // The key authorization presented never landed; the payer's activation for another key, carrying H, did, and the
    // endpoint answers the presented one's transaction for it.
    const presented = await keyAuthorization(PAYER_KEY, ACCESS_KEY, H);
    const unsent = await signed(PAYER_KEY, [], { keyAuthorization: presented.item });
    const other = await signed(PAYER_KEY, [], { keyAuthorization: (await keyAuthorization(PAYER_KEY, ANOTHER_KEY, H)).item, gas: 200_001n });
    const witness: EvmLog = { address: KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC, word(PAYER), H], data: "0x" };
    const spec: TempoLedgerSpec = { network: NETWORK, heads: HEADS, txs: [landed(other, 20n, PAYER, [witness])] };
    const ref: SessionRef = {
      network: NETWORK,
      payee: PAYEE,
      bindingLog: { address: KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: H as never },
      accessKey: { keyId: ACCESS_KEY, token: TOKEN, to: H },
      payer: PAYER,
      signed: keccak256(presented.bytes),
    };
    // The search ends at the transaction, which the next call reads again; the key slot unregistered at both heads is
    // answered first (instrument-live), and the call that resumes there ends where it began, unparseable.
    const first = await subscriptionTempo.status(ref as never, serving(spec, keccak256(other), unsent) as never, FINAL as never);
    expect(first).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: true, search: { block: 20n }, foreign: [] });
    expect(await subscriptionTempo.status(ref as never, serving(spec, keccak256(other), unsent) as never, { ...FINAL, search: { block: 20n } } as never)).toEqual({
      state: "unreadable",
      reason: "unparseable",
      foreign: [],
    });
  });
});

// ── The session's v1 escrow opening.

const ESCROW = "0xe1c4d3dce17bc111181ddf716f75bae49e61a336" as Hex;
const ZERO = "0x0000000000000000000000000000000000000000" as Hex;
const CHANNEL = evmChannelId({ payer: PAYER, payee: PAYEE, token: TOKEN, salt: H, authorizedSigner: ZERO, escrow: ESCROW, chainId: CHAIN }) as Hex;
const openCall: Hex = `${OPEN_V1_SELECTOR}${word(PAYEE).slice(2)}${word(TOKEN).slice(2)}${uint(10_000_000n).slice(2)}${H.slice(2)}${word(ZERO).slice(2)}` as Hex;

describe("mpp/session/tempo: the opening read whole", () => {
  it("never settles on a transaction whose bytes the endpoint answers the presented opening's", async () => {
    // The opening presented never landed; the payer's other opening of the channel did, and the endpoint answers the
    // presented one's bytes for it.
    const validBefore = 1_800_000_000n;
    const presented = await signed(PAYER_KEY, [[ESCROW, openCall]], { validBefore, gas: 300_000n });
    const other = await signed(PAYER_KEY, [[ESCROW, openCall]], { validBefore, gas: 200_000n });
    const opened: EvmLog = {
      address: ESCROW,
      topics: [CHANNEL_OPENED_V1_TOPIC, CHANNEL, word(PAYER), word(PAYEE)],
      data: concat([word(TOKEN), word(ZERO), H, uint(10_000_000n)]) as Hex,
    };
    const spec: TempoLedgerSpec = { network: NETWORK, heads: HEADS, txs: [{ ...landed(other, 20n, PAYER, [opened]), to: ESCROW }], timestamp: (b) => 1_700_000_000n + b };
    const ref: SessionRef = {
      network: NETWORK,
      payee: PAYEE,
      opened: { address: ESCROW, version: "v1", channel: CHANNEL, h: H, chainId: CHAIN },
      payer: PAYER,
      signed: tempoValueOf(bytesOf(presented)!)!.signed,
      nonce: { key: LANE.toString(), value: "0" },
      validBefore: validBefore.toString(),
    };
    // The search ends at the transaction, which the next call reads again, and the call that resumes there ends where it
    // began, unparseable.
    const first = await sessionTempo.status(ref as never, serving(spec, keccak256(other), presented) as never, FINAL as never);
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 20n }, foreign: [] });
    expect(await sessionTempo.status(ref as never, serving(spec, keccak256(other), presented) as never, { ...FINAL, search: { block: 20n } } as never)).toEqual({
      state: "unreadable",
      reason: "unparseable",
      foreign: [],
    });
  });
});

// ── The split-memo charge: stock mppx 0.22.10's transactions under a challenge lcp's `advertise` placed.

/** A Tempo pull charge challenge to the payee, as lcp's `advertise` places it. */
function placed(): WireChallenge {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "charge",
    expires: "2026-09-21T14:18:20Z",
    request: Buffer.from(
      JSON.stringify({ amount: "10000", currency: TOKEN, recipient: PAYEE, methodDetails: { chainId: CHAIN, feePayer: false, supportedModes: ["pull"] } }),
    ).toString("base64url"),
  } as WireChallenge;
  const out = tempoSplitMemo.advertise([offer] as never, H as never, "https://seller.example/atr", offer as never, 0);
  if (!Array.isArray(out)) throw new Error(`advertise refused: ${JSON.stringify(out)}`);
  return out[0] as unknown as WireChallenge;
}

/** The logs the stock client's transaction emits on success: the primary with its attribution memo, then H's split. */
function paidLogs(raw: Hex): EvmLog[] {
  const primary = viemRead(raw).calls[0]!.data;
  const attribution = `0x${primary.slice(2 + 8 + 64 + 64)}` as Hex;
  const logs = (amount: bigint, memo: Hex): EvmLog[] => [
    { address: TOKEN, topics: [TRANSFER_TOPIC, word(PAYER), word(PAYEE)], data: uint(amount) },
    { address: TOKEN, topics: [TRANSFER_WITH_MEMO_TOPIC, word(PAYER), word(PAYEE), memo], data: uint(amount) },
  ];
  return [...logs(9999n, attribution), ...logs(1n, H)];
}

describe("mpp/charge/tempo/split-memo: a transaction read whole", () => {
  it("never settles on a transaction whose bytes the endpoint answers the payment presented's", async () => {
    // The payment presented never landed; the payer's charge under another nonce did, and the endpoint answers the
    // presented one's bytes for it.
    const paid = await mppxPays(placed(), "pull", NOW, DEV_KEY);
    const again = await mppxPays(placed(), "pull", NOW + 30, DEV_KEY);
    const presented = paid.credential.payload["signature"] as Hex;
    const other = again.credential.payload["signature"] as Hex;
    const ref = await tempoSplitMemo.reference(paid.credential as never, placed() as never);
    if ("refused" in ref) throw new Error(`reference refused: ${ref.code}`);
    const spec: TempoLedgerSpec = { network: NETWORK, heads: HEADS, txs: [landed(other, 20n, PAYER, paidLogs(other))] };
    // The search ends at the transaction, which the next call reads again; the value unconsumed at both heads is answered
    // first (instrument-live), and the call that resumes there ends where it began, unparseable.
    const first = await tempoSplitMemo.status(ref as TempoSplitRef, serving(spec, keccak256(other), presented), FINAL);
    expect(first).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: true, search: { block: 20n }, foreign: [] });
    expect(await tempoSplitMemo.status(ref as TempoSplitRef, serving(spec, keccak256(other), presented), { ...FINAL, search: { block: 20n } })).toEqual({
      state: "unreadable",
      reason: "unparseable",
      foreign: [],
    });
  });
});
