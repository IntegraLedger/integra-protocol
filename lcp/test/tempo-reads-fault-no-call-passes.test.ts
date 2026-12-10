// The Tempo reads (mpp-charge-tempo-split-memo.md rule 10; mpp-session-evm-tempo.md rules 6 and 7): a read the node
// cannot answer ends the search, never is skipped, and a fault that no call passes by moving the search on with the head
// is answered `unreadable` at the call that begins at it, never `pending` for ever (read-status rule 19): a transaction
// of the block that consumed the value whose signed bytes the node does not return, a transaction the search position
// carries that the node never serves, and a node whose head is below the block the search position given has reached.
// A position given above the node's final head is no such fault: it is a range the node has not reached, `pending`,
// `search-incomplete`, with range left, never `unreadable` (read-status rules 18 and 19). On a
// constructed Tempo ledger (test/eip155-tempo-mpp-tempo-ledger.ts), one block a second, the head moving on ten blocks
// between calls as a live chain's does; the split-memo transactions are stock `mppx` 0.17.6's, signed through the
// vectors' oracle (test/eip155-tempo-mpp-split-oracle.ts) with Anvil's published development key #0 as the payer.
import { readFileSync } from "node:fs";
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmLog } from "../src/evm.js";
import type { EvmCursor } from "../src/internal/evm.js";
import type { StatusAnswer } from "../src/internal/read.js";
import { tempoValueOf } from "../src/internal/tempo-nonce.js";
import { sessionTempo, subscriptionTempo, type SessionRef } from "../src/mpp.js";
import { tempoSplitMemo, type TempoSplitRef } from "../src/mpp-tempo.js";
import { ACCOUNT_KEYCHAIN, expiringNonceHash, KEY_AUTHORIZATION_WITNESS_TOPIC } from "../src/tempo.js";
import { txHashOf, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { tempoLedgerReader, type TempoLedgerSpec } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";
import { readKeyAuthorization } from "../src/internal/key-authorization.js";
import { carriedKeyAuthorization } from "../src/internal/tempo-envelope.js";
import { issuedAt } from "./evm-blocks.js";

const PAYEE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const PAYER = privateKeyToAccount(DEV_KEY).address;
const PAYEE = privateKeyToAccount(PAYEE_KEY).address;
const CURRENCY = "0x20c0000000000000000000000000000000000000" as const;
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
type Answer = StatusAnswer<bigint, string, EvmCursor>;

/** A Tempo pull charge challenge to the payee, as lcp's `advertise` places it. */
function placed(): WireChallenge {
  const offer = {
    realm: "api.seller.example",
    method: "tempo",
    intent: "charge",
    expires: "2026-09-21T14:18:20Z",
    request: b64({ amount: "10000", currency: CURRENCY, recipient: PAYEE, methodDetails: { chainId: 42431, feePayer: false, supportedModes: ["pull"] } }),
  } as WireChallenge;
  const out = tempoSplitMemo.advertise([offer] as never, H as never, "https://seller.example/atr", offer as never, 0);
  if (!Array.isArray(out)) throw new Error(`advertise refused: ${JSON.stringify(out)}`);
  return out[0] as unknown as WireChallenge;
}

/** The presented charge's reference and its signed bytes. */
async function presented(): Promise<{ ref: TempoSplitRef; raw: Hex }> {
  const paid = await mppxPays(placed(), "pull", NOW, DEV_KEY);
  const ref = await tempoSplitMemo.reference(paid.credential as never, placed() as never);
  if ("refused" in ref) throw new Error(ref.code);
  return { ref: ref as TempoSplitRef, raw: paid.credential.payload["signature"] as Hex };
}

/** The heads of the `call`th call: one mark, the head moving on ten blocks a call. */
const headsAt = (call: number) => ({ latest: 30n + 10n * BigInt(call), safe: 30n + 10n * BigInt(call), finalized: 30n + 10n * BigInt(call) });

/** Three calls, each from the position the last answered (else `first`), the head ten blocks further on each time. */
async function threeCalls(read: (call: number, search: EvmCursor | undefined) => Promise<Answer>, first?: EvmCursor): Promise<Answer[]> {
  const answers: Answer[] = [];
  let search = first;
  for (let call = 0; call < 3; call++) {
    const a = await read(call, search);
    answers.push(a);
    if (a.state === "pending" && a.search !== undefined) search = a.search;
  }
  return answers;
}

describe("mpp/charge/tempo/split-memo: the block that consumed the value holds a transaction whose signed bytes the node does not return", () => {
  it("stops the walk at that transaction, and is unreadable, history-gap, at every call that resumes it there, never a transaction read past", async () => {
    // The value reads consumed from block 20, whose one transaction the node lists and whose signed bytes it does not
    // return: the read skipped it and, finding nothing that took the value, answered pending on every call.
    const { ref } = await presented();
    const value = { sender: PAYER.toLowerCase() as Hex, key: BigInt(ref.nonce.key), nonce: BigInt(ref.nonce.value), signed: ref.signed, validBefore: BigInt(ref.validBefore!) };
    const unread: LedgerTx = { hash: txHashOf("unread"), block: 20n, status: 1, from: PAYER, to: CURRENCY, input: "0x", logs: [] };
    const readers: ReturnType<typeof tempoLedgerReader>[] = [];
    const answers = await threeCalls((call, search) => {
      const reader = tempoLedgerReader({ network: "eip155:42431", heads: headsAt(call), txs: [unread], consumed: [{ value, from: 20n }] });
      readers.push(reader);
      return tempoSplitMemo.status(ref, reader, { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) }) as Promise<Answer>;
    });
    // The first call closes the walk on block 20 and stops at its first transaction, `pending` at that position; every
    // later call resumes it there and stops where it began.
    expect(answers).toEqual([
      { state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 31n, walk: { of: "nonce", consumed: 20n, unconsumed: 19n } }, foreign: [] },
      { state: "unreadable", reason: "history-gap", foreign: [] },
      { state: "unreadable", reason: "history-gap", foreign: [] },
    ]);
    // Each call listed the block's transactions and asked the node for that transaction's signed bytes.
    for (const r of readers) expect(r.calls).toEqual(expect.arrayContaining(["blockTransactions", "raw"]));
  });

  it("finds the transaction that took the value beside one whose bytes the node does not return", async () => {
    // The presented transaction reverted in block 20, logging nothing the search meets, beside the unread one.
    const { ref, raw } = await presented();
    const reverted: LedgerTx = { hash: keccak256(raw), block: 20n, status: 0, from: PAYER, to: CURRENCY, input: "0x", logs: [], raw };
    const unread: LedgerTx = { hash: txHashOf("unread"), block: 20n, status: 1, from: PAYER, to: CURRENCY, input: "0x", logs: [] };
    const reader = tempoLedgerReader({ network: "eip155:42431", heads: headsAt(0), txs: [unread, reverted] });
    // The act's own transaction, reverted, which would answer transaction-failed: the search proving no absence, the
    // answer is absence-unproven, the position carrying the transaction found.
    expect(await tempoSplitMemo.status(ref, reader, { act: "payment", finality: "finalized" })).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { block: 31n, found: keccak256(raw) },
      foreign: [],
    });
  });
});

describe("mpp/charge/tempo/split-memo: a transaction the search position carries that the node never serves", () => {
  it("is unreadable by its reason at every call that carries it, however far the head moves on, the read made before the pages", async () => {
    const { ref } = await presented();
    const order: string[] = [];
    const answers = await threeCalls(
      (call, search) => {
        const base = tempoLedgerReader({ network: "eip155:42431", heads: headsAt(call), txs: [] });
        const reader = {
          ...base,
          logs: async (f: Parameters<typeof base.logs>[0]) => {
            order.push("logs");
            return base.logs(f);
          },
          receipt: async (h: Hex) => {
            order.push("receipt");
            return Promise.reject(new ReaderError("transport", "rate limited"));
          },
        };
        return tempoSplitMemo.status(ref, reader, { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) }) as Promise<Answer>;
      },
      { block: 31n, found: txHashOf("taken") },
    );
    expect(answers).toEqual([0, 1, 2].map(() => ({ state: "unreadable", reason: "transport", foreign: [] })));
    expect(order).toEqual(["receipt", "receipt", "receipt"]);
  });
});

describe("the Tempo reads on a node whose head is below the block the position given has reached", () => {
  // An earlier call reached block 70 through a node at the head; this node's latest head is block 30, its final head too.
  // The search position given (block 71) is above it: unreadable, history-gap. A position given (block 60) above its
  // final head is a range it has not reached: pending, search-incomplete, with range left.
  const notReached = { state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] };
  const behind = (spec: Partial<TempoLedgerSpec> = {}) => tempoLedgerReader({ network: "eip155:42431", heads: headsAt(0), txs: [], ...spec });

  it("mpp/charge/tempo/split-memo: unreadable, history-gap, or above its final head search-incomplete, its pages never read as read whole", async () => {
    const { ref } = await presented();
    const reader = behind();
    expect(await tempoSplitMemo.status(ref, reader, { act: "payment", finality: "finalized", search: { block: 71n } })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(await tempoSplitMemo.status(issuedAt(ref, 60n), reader, { act: "payment", finality: "finalized" })).toEqual(notReached);
    expect(reader.calls).toContain("block");
    expect(reader.calls).not.toContain("logs");
  });

  it("mpp/session/tempo: unreadable, history-gap, its pages never read as read whole", async () => {
    const T = JSON.parse(readFileSync(new URL("../vectors/mpp-session-tempo.json", import.meta.url), "utf8"));
    const L1 = T["L1"] as { raw: Hex; sender: Hex; receipt: { logs: EvmLog[] } };
    const opened = L1.receipt.logs.find((l) => l.topics[0] === "0xdebaba36f0e9c7978f536fed432d9360b1f9646d7ca88531c34c3eae43f154a7")!;
    const raw = new Uint8Array(Buffer.from(L1.raw.slice(2), "hex"));
    const v = tempoValueOf(raw)!;
    const ref = {
      network: "eip155:42431",
      opened: { address: opened.address, version: "v2", channel: opened.topics[1]!, h: `0x${opened.data.slice(2 + 64 * 3, 2 + 64 * 4)}`, chainId: 42431 },
      payer: L1.sender,
      payee: `0x${opened.topics[3]!.slice(26)}`,
      signed: expiringNonceHash(raw, L1.sender) as Hex,
      nonce: { key: v.key.toString(), value: v.nonce.toString() },
      ...(v.validBefore === null ? {} : { validBefore: v.validBefore.toString() }),
    } as unknown as SessionRef;
    const reader = behind();
    expect(await sessionTempo.status(ref as never, reader as never, { act: "payment", finality: "finalized", search: { block: 71n } } as never)).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
    expect(reader.calls).not.toContain("logs");
  });

  it("mpp/subscription/tempo: unreadable, history-gap, or above its final head search-incomplete, its pages never read as read whole", async () => {
    const V = JSON.parse(readFileSync(new URL("../vectors/mpp-subscription-tempo.json", import.meta.url), "utf8"));
    const LIVE = V["L2"] as { raw: Hex; receipt: { logs: EvmLog[] }; transferTo: Hex; transferToken: Hex };
    const carried = carriedKeyAuthorization(new Uint8Array(Buffer.from(LIVE.raw.slice(2), "hex"))) as Hex;
    const witness = LIVE.receipt.logs[0]!;
    const ref: SessionRef = {
      network: "eip155:42431",
      payee: LIVE.transferTo,
      bindingLog: { address: ACCOUNT_KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: witness.topics[2]! as never },
      accessKey: { keyId: (readKeyAuthorization(carried) as { keyId: Hex }).keyId.toLowerCase() as Hex, token: LIVE.transferToken, to: `0x${"00".repeat(32)}` },
      payer: `0x${witness.topics[1]!.slice(26)}` as Hex,
      signed: keccak256(carried),
    };
    const reader = behind();
    expect(await subscriptionTempo.status(ref as never, reader as never, { act: "payment", finality: "finalized", search: { block: 71n } } as never)).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
    expect(await subscriptionTempo.status(issuedAt(ref as never, 60n), reader as never, { act: "payment", finality: "finalized" } as never)).toEqual(notReached);
    expect(reader.calls).not.toContain("logs");
  });
});
