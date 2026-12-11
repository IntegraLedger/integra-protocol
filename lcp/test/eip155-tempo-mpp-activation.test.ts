// mpp/subscription/tempo's read of an activation by its key slot and its search (profile mpp-session-evm-tempo.md
// rule 7), on the live Moderato activation, row "L2" of vectors/mpp-subscription-tempo.json (read from
// https://rpc.moderato.tempo.xyz on 2026-09-25): the account whose root key signed the key authorization it carries is
// the witness log's account, and the read settles on it only where that account is the reference's payer and the key
// authorization's one recipient the option's payee; every answer naming the activation names that recipient
// (`named`), the vector's `transferTo`. The keychain's state is constructed from the ledger's own
// transactions (test/eip155-tempo-mpp-tempo-ledger.ts), whose log search returns no reverted receipt's logs.
import { readFileSync } from "node:fs";
import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmLog } from "../src/evm.js";
import { readKeyAuthorization } from "../src/internal/key-authorization.js";
import { KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC } from "../src/internal/tempo-key-slot.js";
import { carriedKeyAuthorization, keyAuthorizationSigner } from "../src/internal/tempo-envelope.js";
import { subscriptionTempo, type SessionRef } from "../src/mpp.js";
import { ACCOUNT_KEYCHAIN, KEY_AUTHORIZATION_WITNESS_TOPIC } from "../src/tempo.js";
import { tempoLedgerReader, type TempoLedgerSpec } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY } from "./eip155-tempo-mpp-split-oracle.js";
import { anotherType } from "./read-kit/forms/eip155-tempo-mpp-tempo.js";
import { atIssue, NO_WALK, walkingReader } from "./evm-blocks.js";

const V = JSON.parse(readFileSync(new URL("../vectors/mpp-subscription-tempo.json", import.meta.url), "utf8"));
const LIVE = V["L2"] as { raw: Hex; receipt: { status: 0 | 1; blockNumber: string; logs: EvmLog[] }; transferTo: Hex; transferToken: Hex; expectSettled: { transaction: Hex } };
const TX = LIVE.expectSettled.transaction;
const BLOCK = BigInt(LIVE.receipt.blockNumber);
const bytes = (h: string): Uint8Array => new Uint8Array(Buffer.from(h.slice(2), "hex"));
const carried = carriedKeyAuthorization(bytes(LIVE.raw)) as Hex;
const witness = LIVE.receipt.logs[0]!;
const account = `0x${witness.topics[1]!.slice(26)}` as Hex;
const key = readKeyAuthorization(carried) as { keyId: Hex };
const OTHER = "0x4444444444444444444444444444444444444444" as Hex;
const HEADS = { latest: BLOCK + 10n, safe: BLOCK + 5n, finalized: BLOCK + 5n };
const timestamp = (b: bigint): bigint => 1_800_000_000n + b;

/** The ledger's endpoint, a node that serves the block walk's headers, blocks' receipts and signed bytes. */
const ledger = (over: Partial<TempoLedgerSpec> = {}) => {
  const spec: TempoLedgerSpec = {
    network: "eip155:42431",
    heads: HEADS,
    timestamp,
    txs: [{ hash: TX, block: BLOCK, status: 1, from: account, to: null, input: "0x", logs: LIVE.receipt.logs, raw: LIVE.raw }],
    ...over,
  };
  return walkingReader(tempoLedgerReader(spec), { txs: spec.txs, latest: spec.heads.latest, keepsFailedLogs: true });
};
/**
 * The same ledger through a node that refuses the walk's headers and blocks' receipts (`NO_WALK`): the walk, begun at the
 * search's start, moves nowhere, and with the pages beside it read to the head the answer is `pending`,
 * `search-incomplete`, with no range left, never `absence-unproven`, which says the search was read whole (read-status
 * rule 19; eip155-block-walk rule 3).
 */
const refusing = (over: Partial<TempoLedgerSpec> = {}) => ({ ...ledger(over), ...NO_WALK });
/** The walk's position where it began in the call and moved nowhere: at the block after the position at issue. */
const begun = (issued = ISSUED) => expect.objectContaining({ from: issued + 1n, next: issued + 1n });
/**
 * The walk's position once the call read from the block after the position at issue to `next`: its end the latest head
 * of the call that began it, read whole where `next` is the block after it (the profile eip155-block-walk, rules 9 and 13).
 */
const walked = (issued = ISSUED, next = HEADS.latest + 1n) => expect.objectContaining({ from: issued + 1n, end: HEADS.latest, next });
/** The block of the position at issue the reference states, where a test states no other. */
const ISSUED = BLOCK - 100n;
const ref = (over: Partial<SessionRef> = {}): SessionRef => ({
  network: "eip155:42431",
  payee: LIVE.transferTo,
  bindingLog: { address: ACCOUNT_KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: witness.topics[2]! as never },
  accessKey: { keyId: key.keyId.toLowerCase() as Hex, token: LIVE.transferToken, to: `0x${"00".repeat(32)}` },
  payer: account,
  signed: keccak256(carried),
  position: atIssue(ISSUED),
  ...over,
});
const query = { act: "payment", finality: "finalized" } as const;
const MOVED = [{ asset: LIVE.transferToken, to: LIVE.transferTo, amount: "1000000", transaction: TX, place: 3 }];

describe("the activation read on the live Moderato activation", () => {
  it("recovers the witness log's account as the root key's signer, and settles with what moved from it", async () => {
    expect(witness.topics[0]).toBe(KEY_AUTHORIZATION_WITNESS_TOPIC);
    expect(keyAuthorizationSigner(bytes(carried))).toBe(account);
    expect(await subscriptionTempo.status(ref() as never, ledger() as never, query)).toEqual({
      state: "settled",
      transaction: TX,
      position: BLOCK,
      finality: "finalized",
      presented: "yes",
      signer: account,
      moved: MOVED,
      named: LIVE.transferTo,
      foreign: [],
    });
    expect(await subscriptionTempo.status(ref({ signed: `0x${"11".repeat(32)}` }) as never, ledger() as never, query)).toMatchObject({ state: "settled", presented: "no" });
  });

  it("names the payer's activation for another recipient a foreign item, which consumed the key's slot, carrying H: search-incomplete through a node that refuses the walk", async () => {
    // It consumed the slot and names another account, which would answer instrument-consumed; through a node that refuses
    // the walk's reads, the search for H is the log listing, which proves no absence (mpp-session-evm-tempo.md rule 7;
    // read-status rule 25), beside a walk that moved nowhere: search-incomplete.
    expect(await subscriptionTempo.status(ref({ payee: OTHER }) as never, refusing() as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n, found: TX, proof: begun() },
      foreign: [{ transaction: TX, position: BLOCK, signer: account, moved: MOVED, named: LIVE.transferTo, reason: "other-account" }],
    });
  });

  it("names it a foreign item where the payer is another, whose slot reads unconsumed: instrument-live", async () => {
    expect(await subscriptionTempo.status(ref({ payer: OTHER }) as never, ledger() as never, query)).toEqual({
      state: "pending",
      reason: "instrument-live",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n },
      foreign: [{ transaction: TX, position: BLOCK, signer: account, moved: MOVED, named: LIVE.transferTo, reason: "other-signer" }],
    });
  });

  it("settles on it where the reference names another key, whose slot reads unconsumed: the payer's activation under another key is the act", async () => {
    // The key is the single-use value an activation spends, which never narrows which act is the act (read-status rules
    // 7 and 15): the payer's activation carrying H that names the payee as its one recipient settles, under whatever key.
    expect(await subscriptionTempo.status(ref({ accessKey: { keyId: OTHER, token: LIVE.transferToken, to: `0x${"00".repeat(32)}` as Hex } }) as never, ledger() as never, query)).toEqual({
      state: "settled",
      transaction: TX,
      position: BLOCK,
      finality: "finalized",
      presented: "yes",
      signer: account,
      moved: MOVED,
      named: LIVE.transferTo,
      foreign: [],
    });
  });
});

describe("the activation read by the key slot", () => {
  it("finds a reverted activation the log search does not list by its slot: transaction-failed but for the search, search-incomplete through a node that refuses the walk", async () => {
    const reader = refusing({ txs: [{ hash: TX, block: BLOCK, status: 0, from: account, to: null, input: "0x", logs: LIVE.receipt.logs, raw: LIVE.raw }] });
    expect(await reader.logs({ address: ACCOUNT_KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC], fromBlock: 0n, toBlock: HEADS.latest })).toEqual([]);
    // Through a node that refuses the walk's reads the search for H is a log listing, which proves no absence
    // (mpp-session-evm-tempo.md rule 7; read-status rule 25), beside a walk that moved nowhere: the read carries the
    // reverted activation it found in its position, search-incomplete.
    expect(await subscriptionTempo.status(ref() as never, reader as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n, found: TX, proof: begun() },
      foreign: [],
    });
    expect(reader.calls).toContain("blockTransactions");
  });

  it("settles on the activation the slot's read finds below the position given: an act found decides before the position (read-status rule 16)", async () => {
    expect(await subscriptionTempo.status(ref({ position: atIssue(BLOCK + 2n) }) as never, ledger() as never, query)).toEqual({
      state: "settled",
      transaction: TX,
      position: BLOCK,
      finality: "finalized",
      presented: "yes",
      signer: account,
      moved: MOVED,
      named: LIVE.transferTo,
      foreign: [],
    });
  });

  it("keeps the walk to the slot's consumer below the position given where a read fails, and is unreadable by its reason at the call that resumes the walk there (read-status rule 19)", async () => {
    const after = BLOCK + 2n;
    const failing = (error: ReaderError) => {
      const base = ledger();
      return {
        ...base,
        call: async (to: Hex, data: Hex, block: bigint) => {
          if (block < after) throw error;
          return base.call(to, data, block);
        },
      };
    };
    // The slot's state below the position given pruned, the slot's read refused, and the first block's transactions the
    // endpoint does not list. The walk that finds the consumer keeps its progress in the search position: the first call
    // moves it on as far as it reads, `pending`, and the next, resuming from there, fails where it began: unreadable by
    // the read's reason (read-status rule 19).
    const readers = [failing(new ReaderError("history", "state pruned")), failing(new ReaderError("transport", "connection reset")), ledger({ unlisted: [BLOCK] })];
    // Read consumed at 1 and 3 blocks below the final head, the next read, 7 below and below the position given,
    // refused; and, with every state read served, closed on the activation's block, whose transactions are not listed.
    const walks = [
      { of: "slot", consumed: HEADS.finalized - 3n, step: 4n },
      { of: "slot", consumed: HEADS.finalized - 3n, step: 4n },
      { of: "slot", consumed: BLOCK, unconsumed: BLOCK - 1n },
    ];
    const reasons = ["history-gap", "transport", "transport"];
    for (const [i, reader] of readers.entries()) {
      const first = await subscriptionTempo.status(ref({ position: atIssue(after) }) as never, reader as never, query);
      expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: HEADS.finalized + 1n, walk: walks[i], proof: walked(after) }, foreign: [] });
      const next = await subscriptionTempo.status(ref({ position: atIssue(after) }) as never, reader as never, { ...query, search: (first as { search: object }).search } as never);
      expect(next).toEqual({ state: "unreadable", reason: reasons[i], foreign: [] });
    }
  });

  it("answers instrument-live while the slot is unconsumed, and once its signed expiry has passed, through a node that refuses the walk, search-incomplete, its search proving no absence", async () => {
    const empty = refusing({ txs: [] });
    expect(await subscriptionTempo.status(ref() as never, empty as never, query)).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: false, search: { block: HEADS.finalized + 1n }, foreign: [] });
    const lapsed = { ...ref().accessKey!, expiry: (timestamp(HEADS.finalized) - 1n).toString() };
    // The payer's activation under another key, carrying H, is found by the log listing alone, which proves no absence
    // (mpp-session-evm-tempo.md rule 7; read-status rule 25): where the lapse would answer instrument-unused, the read,
    // its walk refused where it began, answers search-incomplete.
    expect(await subscriptionTempo.status(ref({ accessKey: lapsed }) as never, empty as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n, proof: begun() },
      foreign: [],
    });
    // Passed at the latest head alone: the read waits for the final mark.
    const above = { ...ref().accessKey!, expiry: (timestamp(HEADS.latest) - 1n).toString() };
    expect(await subscriptionTempo.status(ref({ accessKey: above }) as never, empty as never, query)).toEqual({ state: "pending", reason: "below-mark", rangeLeft: false, search: { block: HEADS.finalized + 1n }, foreign: [] });
  });

  it("answers search-incomplete where the slot reads consumed and no transaction of its block registers it", async () => {
    const reader = ledger({ txs: [], keys: [{ account, keyId: key.keyId, from: BLOCK }] });
    // The walk found the slot's first consumed block and read its transactions whole: its position is carried.
    expect(await subscriptionTempo.status(ref() as never, reader as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n, walk: { of: "slot", consumed: BLOCK, unconsumed: BLOCK - 1n }, proof: walked() },
      foreign: [],
    });
  });

  it("reads a revoked slot as consumed", async () => {
    const reader = ledger({ txs: [], keys: [{ account, keyId: key.keyId, from: BLOCK, revoked: BLOCK + 1n }] });
    const lapsed = { ...ref().accessKey!, expiry: (timestamp(HEADS.finalized) - 1n).toString() };
    expect(await subscriptionTempo.status(ref({ accessKey: lapsed }) as never, reader as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n, walk: { of: "slot", consumed: BLOCK, unconsumed: BLOCK - 1n }, proof: walked() },
      foreign: [],
    });
  });

  it("ends the walk where the node does not return the signed bytes of a transaction of the consuming block, which the next call reads again", async () => {
    // The read named a transaction whose bytes the node did not return as one it could not decode, though the node
    // may return them on the next call: a read that did not complete is no item of what the ledger holds.
    const reader = ledger({ txs: [{ hash: TX, block: BLOCK, status: 0, from: account, to: null, input: "0x", logs: LIVE.receipt.logs }], keys: [{ account, keyId: key.keyId, from: BLOCK }] });
    // The walk keeps its progress in the search position: the first call finds the slot's first consumed block and
    // stops at its first transaction, whose bytes the node does not return, `pending` at that position; the block walk,
    // which meets that transaction too, stops at its block.
    const walk = { of: "slot", consumed: BLOCK, unconsumed: BLOCK - 1n };
    const first = await subscriptionTempo.status(ref() as never, reader as never, query);
    expect(first).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      search: { block: HEADS.finalized + 1n, walk, proof: walked(ISSUED, BLOCK) },
      foreign: [],
    });
    // The next call resumes both walks there, and the node, which lists the transaction in its block and does not return
    // its bytes, ends them where they began, as on every later call: the read held the search there, pending, on every
    // call.
    expect(await subscriptionTempo.status(ref() as never, reader as never, { ...query, search: (first as { search: object }).search } as never)).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
  });

  it("refuses a reader without the state reads, and a reference whose expiry is not a Unix second", async () => {
    const { storageAt: _s, nonceAt: _n, blockTransactions: _b, ...plain } = ledger();
    expect(await subscriptionTempo.status(ref() as never, plain as never, query)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    for (const expiry of ["0", "01", "-1", "18446744073709551616", 5]) {
      const bad = { ...ref().accessKey!, expiry } as never;
      expect(await subscriptionTempo.status(ref({ accessKey: bad }) as never, ledger() as never, query), String(expiry)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    }
  });
});

describe("the activation read by the witness's burn mark", () => {
  // The payer's `burnKeyAuthorizationWitness(H)` (tempoxyz/tempo `tempo/v1.19.3` `crates/precompiles/src/account_keychain/mod.rs:457-465`),
  // with its `KeyAuthorizationWitnessBurned(account, H)` log, in a block of its own; no activation lands.
  const BURN = `0x${"b0".repeat(32)}` as Hex;
  const burnTx = (block: bigint) => ({
    hash: BURN,
    block,
    status: 1 as const,
    from: account,
    to: ACCOUNT_KEYCHAIN,
    input: "0x" as Hex,
    logs: [{ address: ACCOUNT_KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC, witness.topics[1]!, witness.topics[2]!], data: "0x" as Hex }],
  });

  it("answers search-incomplete through a node that refuses the walk where the payer burned H, naming the burn a foreign item of another kind, carrying H", async () => {
    // The burn consumed the value, which would answer instrument-consumed; through a node that refuses the walk's reads
    // the search for H is a log listing, which proves no absence (mpp-session-evm-tempo.md rule 7; read-status rule 25),
    // beside a walk that moved nowhere.
    expect(await subscriptionTempo.status(ref() as never, refusing({ txs: [burnTx(BLOCK + 1n)] }) as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n, found: BURN, proof: begun() },
      foreign: [{ transaction: BURN, position: BLOCK + 1n, signer: account, moved: [], reason: "other-kind" }],
    });
  });

  it("answers search-incomplete where the burn lies at or before the position given and its search, through a node that refuses the walk, proves no absence: before-position needs the proof every failed needs (read-status rule 16)", async () => {
    expect(await subscriptionTempo.status(ref({ position: atIssue(BLOCK + 2n) }) as never, refusing({ txs: [burnTx(BLOCK + 1n)] }) as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n, found: BURN, proof: begun(BLOCK + 2n) },
      foreign: [{ transaction: BURN, position: BLOCK + 1n, signer: account, moved: [], reason: "other-kind" }],
    });
  });

  it("answers search-incomplete where the mark reads burned and its block holds no burn log", async () => {
    const reader = ledger({ txs: [], burns: [{ account, witness: witness.topics[2]!, from: BLOCK }] });
    expect(await subscriptionTempo.status(ref() as never, reader as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: HEADS.finalized + 1n, walk: { of: "burn", consumed: BLOCK, unconsumed: BLOCK - 1n }, proof: walked() },
      foreign: [],
    });
  });

  it("keeps the walk to the burn where the endpoint does not hold the state the burn's first block needs, and is unreadable, history-gap, at the call that resumes it there (read-status rule 19)", async () => {
    const base = ledger({ txs: [], burns: [{ account, witness: witness.topics[2]!, from: ISSUED - 50n }] });
    const reader = {
      ...base,
      call: async (to: Hex, data: Hex, block: bigint) => {
        if (block < ISSUED) throw new ReaderError("history", "state pruned");
        return base.call(to, data, block);
      },
    };
    // The walk keeps its progress in the search position: the first call reads down as far as the node holds the state,
    // `pending`; the next resumes there and fails where it began: unreadable, history-gap.
    const first = await subscriptionTempo.status(ref() as never, reader as never, query);
    expect(first).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      // Read burned at 1, 3, 7, 15, 31 and 63 blocks below the final head; the next read, 127 below, is refused.
      search: { block: HEADS.finalized + 1n, walk: { of: "burn", consumed: HEADS.finalized - 63n, step: 64n }, proof: walked() },
      foreign: [],
    });
    expect(await subscriptionTempo.status(ref() as never, reader as never, { ...query, search: (first as { search: object }).search } as never)).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
  });
});

describe("the witness burn's vector row (vectors/mpp-subscription-tempo.json, BURN)", () => {
  const F = V["fixed"] as { payer: Hex; H: Hex; accessKey: Hex };
  const B = V["BURN"] as { expectCall: Hex; expectBurnedTopics: Hex[]; burnedAnswer: Hex; expectStatus: object };

  it("asks the keychain for the burn mark and finds the burn by its log, answering as the row states", async () => {
    const asked: Hex[] = [];
    // The burn's transaction, signed by the payer's key (Anvil's published development key #0, `fixed.payer`), its hash
    // its bytes' keccak-256, so that the block walk holds it to them.
    const raw = await anotherType(DEV_KEY, "the payer's burn of H");
    const hash = keccak256(raw) as Hex;
    const base = ledger({ txs: [{ hash, block: BLOCK + 1n, status: 1, from: F.payer, to: ACCOUNT_KEYCHAIN, input: "0x", logs: [{ address: ACCOUNT_KEYCHAIN, topics: B.expectBurnedTopics, data: "0x" }], raw }] });
    const reader = {
      ...base,
      call: async (to: Hex, data: Hex, block: bigint) => {
        asked.push(data);
        const answer = await base.call(to, data, block);
        if (data === B.expectCall && block >= BLOCK + 1n) expect(answer).toBe(B.burnedAnswer);
        return answer;
      },
    };
    const r = ref({
      payer: F.payer,
      bindingLog: { address: ACCOUNT_KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: F.H as never },
      accessKey: { keyId: F.accessKey.toLowerCase() as Hex, token: LIVE.transferToken, to: `0x${"00".repeat(32)}` },
    });
    const answer = await subscriptionTempo.status(r as never, reader as never, query);
    expect(asked).toContain(B.expectCall);
    expect(answer).toMatchObject({ ...B.expectStatus, transaction: hash, foreign: [] });
  });
});

describe("the recorded reverted activation (test/fixtures/tempo-access-key.json, revertedActivation)", () => {
  const F = JSON.parse(readFileSync(new URL("./fixtures/tempo-access-key.json", import.meta.url), "utf8"));
  const r = F.revertedActivation.receipt as { transactionHash: Hex; status: 0; blockNumber: string; logs: EvmLog[] };
  const at = BigInt(r.blockNumber);
  const heads = { latest: BigInt(F.finalized), safe: BigInt(F.finalized), finalized: BigInt(F.finalized) };

  it("its receipt holds the witness log; the slot places it, and without its signed bytes the walk stops there, the call resuming it unreadable, history-gap, never naming it undecoded", async () => {
    expect(r.status).toBe(0);
    expect(r.logs[0]!.topics).toEqual([KEY_AUTHORIZATION_WITNESS_TOPIC, `0x${"00".repeat(12)}${F.account.slice(2)}`, F.revertedActivation.witness]);
    const txs = [{ hash: r.transactionHash, block: at, status: 0 as const, from: F.account, to: null, input: "0x" as Hex, logs: r.logs }];
    const reader = walkingReader(
      tempoLedgerReader({ network: "eip155:42431", heads, txs, keys: [{ account: F.account, keyId: F.revertedActivation.keyId, from: at }] }),
      { txs, latest: heads.latest, keepsFailedLogs: true },
    );
    const recorded: SessionRef = {
      network: "eip155:42431",
      payee: F.recipient,
      bindingLog: { address: ACCOUNT_KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: F.revertedActivation.witness },
      accessKey: { keyId: F.revertedActivation.keyId, token: F.token, to: `0x${"00".repeat(32)}` },
      payer: F.account,
      // The recording holds no key authorization's bytes; the read compares none whose transaction it cannot decode.
      signed: `0x${"11".repeat(32)}`,
      position: atIssue(at - 1000n),
    };
    const q = { act: "payment", finality: "finalized" } as const;
    const { signed: _, ...unsigned } = recorded;
    expect(await subscriptionTempo.status(unsigned as never, reader as never, q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    // The walk finds the slot's first consumed block, and the node does not return the signed bytes of its transaction:
    // the first call stops there, `pending`, its position the walk's, the block walk stopped at that block too; the next
    // resumes there and fails where it began (read-status rule 19).
    const walk = { of: "slot", consumed: at, unconsumed: at - 1n };
    const first = await subscriptionTempo.status(recorded as never, reader as never, q);
    expect(first).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      search: { block: heads.finalized + 1n, walk, proof: expect.objectContaining({ from: at - 999n, end: heads.latest, next: at }) },
      foreign: [],
    });
    expect(await subscriptionTempo.status(recorded as never, reader as never, { ...q, search: (first as { search: object }).search } as never)).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
  });
});
