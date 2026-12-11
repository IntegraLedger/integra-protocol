// mpp/session/tempo's read of an opening the caller gives as another act by its reference, on the live Moderato v2
// opening, row "L1" of vectors/mpp-session-tempo.json (read from https://rpc.moderato.tempo.xyz on 2026-09-25): the
// reference's `signed` is the hash over what the opening's sender signed (`expiringNonceHash`).
import { readFileSync } from "node:fs";
import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmLog } from "../src/evm.js";
import { tempoValueOf } from "../src/internal/tempo-nonce.js";
import { sessionTempo, type SessionRef } from "../src/mpp.js";
import { expiringNonceHash } from "../src/tempo.js";
import { ledgerReader } from "./eip155-tempo-mpp-ledger.js";
import { tempoLedgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import { atIssue, issuedAt, walkingReader } from "./evm-blocks.js";

const T = JSON.parse(readFileSync(new URL("../vectors/mpp-session-tempo.json", import.meta.url), "utf8"));
const L1 = T["L1"] as { raw: Hex; sender: Hex; receipt: { status: 0 | 1; blockNumber: string; logs: EvmLog[] } };
const BLOCK = BigInt(L1.receipt.blockNumber);
const opened = L1.receipt.logs.find((l) => l.topics[0] === "0xdebaba36f0e9c7978f536fed432d9360b1f9646d7ca88531c34c3eae43f154a7")!;
const word = (i: number): Hex => `0x${opened.data.slice(2 + 64 * i, 2 + 64 * (i + 1))}`;
const raw = new Uint8Array(Buffer.from(L1.raw.slice(2), "hex"));

describe("the Tempo session read of an opening given as another act by its reference", () => {
  const signed = expiringNonceHash(raw, L1.sender) as Hex;
  const ref = {
    network: "eip155:42431",
    opened: { address: opened.address, version: "v2", channel: opened.topics[1]!, h: word(3), chainId: 42431 },
    payer: L1.sender,
    payee: `0x${opened.topics[3]!.slice(26)}`,
    signed,
    // The position at issue the opening's challenge states: the block below the opening's.
    position: atIssue(BLOCK - 1n),
  } as unknown as SessionRef;
  const reader = ledgerReader({
    network: "eip155:42431",
    heads: { latest: BLOCK + 10n, safe: BLOCK + 5n, finalized: BLOCK + 5n },
    txs: [{ hash: keccak256(L1.raw), block: BLOCK, status: 1, from: L1.sender, to: opened.address, input: "0x", logs: L1.receipt.logs, raw: L1.raw }],
  });
  const query = { act: "payment", finality: "finalized" } as const;

  it("records the channel's payee, ChannelOpened's topic 3, as the deposit's beneficiary and the log's address as its contract (mpp-session-evm-tempo.md rule 6)", async () => {
    const payee = `0x${opened.topics[3]!.slice(26)}`;
    const answer = await sessionTempo.status(ref as never, reader as never, query);
    expect(answer.state === "unreadable" ? undefined : answer.moved?.map((m) => [m.to, m.contract, m.beneficiary])).toEqual([
      [payee, opened.address.toLowerCase(), payee],
    ]);
  });

  it("settles on the opening; given by its reference as another act, names it a foreign item, given", async () => {
    expect((await sessionTempo.status(ref as never, reader as never, query)).state).toBe("settled");
    const answer = await sessionTempo.status(ref as never, reader as never, { ...query, others: [{ ref: { signed } }] } as never);
    expect(answer.state).not.toBe("settled");
    expect(answer.foreign.map((f) => [f.transaction.toLowerCase(), f.reason])).toEqual([[keccak256(L1.raw), "given"]]);
  });

  it("keeps the walk to the opening's value's consumer below the position given where a read fails, and is unreadable by its reason at the call that resumes it there (read-status rule 19)", async () => {
    const v = tempoValueOf(raw)!;
    const withValue = {
      ...(ref as object),
      nonce: { key: v.key.toString(), value: v.nonce.toString() },
      ...(v.validBefore === null ? {} : { validBefore: v.validBefore.toString() }),
    } as unknown as SessionRef;
    // A node that serves the block walk's headers, blocks' receipts and signed bytes over the ledger.
    const txs = [{ hash: keccak256(L1.raw), block: BLOCK, status: 1 as const, from: L1.sender, to: opened.address, input: "0x" as Hex, logs: L1.receipt.logs, raw: L1.raw }];
    const base = walkingReader(tempoLedgerReader({ network: "eip155:42431", heads: { latest: BLOCK + 10n, safe: BLOCK + 5n, finalized: BLOCK + 5n }, txs }), { txs, latest: BLOCK + 10n });
    // The search starts above the opening, whose value reads consumed at the position given: its consumer is looked for below.
    const after = BLOCK + 2n;
    for (const [error, reason] of [[new ReaderError("history", "state pruned"), "history-gap"], [new ReaderError("transport", "connection reset"), "transport"]] as const) {
      const fail = <T>(block: bigint, read: () => Promise<T>): Promise<T> => (block < after ? Promise.reject(error) : read());
      const reader = {
        ...base,
        storageAt: (a: Hex, slot: Hex, block: bigint) => fail(block, () => base.storageAt(a, slot, block)),
        nonceAt: (account: Hex, block: bigint) => fail(block, () => base.nonceAt(account, block)),
        call: (to: Hex, data: Hex, block: bigint) => fail(block, () => base.call(to, data, block)),
      };
      // The walk reads down from the final head, consumed at 1 and 3 blocks below it; the next read, below the position
      // given, fails. The walk keeps its progress, `pending`; the call that resumes it there fails where it began. The
      // block walk, from the block after the position given to the latest head, its end, is read whole beside it.
      const first = await sessionTempo.status(issuedAt(withValue as never, after), reader as never, query);
      expect(first).toEqual({
        state: "pending",
        reason: "search-incomplete",
        rangeLeft: true,
        search: { block: BLOCK + 6n, walk: { of: "nonce", consumed: BLOCK + 2n, step: 4n }, proof: expect.objectContaining({ from: after + 1n, end: BLOCK + 10n, next: BLOCK + 11n }) },
        foreign: [],
      });
      const next = await sessionTempo.status(issuedAt(withValue as never, after), reader as never, { ...query, search: (first as { search: object }).search } as never);
      expect(next).toEqual({ state: "unreadable", reason, foreign: [] });
    }
  });

  it("keeps what the search read where a receipt it reads after its pages is out of the reader's form, and where that read ends the search at the block the call began from, is unreadable by its reason (read-status rule 19)", async () => {
    const copy = "0x" + "c0".repeat(32);
    const spec = {
      network: "eip155:42431",
      heads: { latest: BLOCK + 10n, safe: BLOCK + 5n, finalized: BLOCK + 5n },
      txs: [
        { hash: keccak256(L1.raw), block: BLOCK, status: 1 as const, from: L1.sender, to: opened.address, input: "0x" as Hex, logs: L1.receipt.logs, raw: L1.raw },
        { hash: copy as Hex, block: BLOCK + 3n, status: 1 as const, from: opened.address, to: opened.address, input: "0x" as Hex, logs: [opened] },
      ],
    };
    const base = ledgerReader(spec);
    const outOfForm = (bad: string) => ({
      ...base,
      receipt: async (tx: Hex) => (tx.toLowerCase() === bad ? ({ status: 1, blockNumber: "x", logs: [] } as never) : base.receipt(tx)),
    });
    // The opening found on the first page answers as found though a transaction met after it is answered out of form.
    expect(await sessionTempo.status(ref as never, outOfForm(copy) as never, query)).toMatchObject({ state: "settled", transaction: keccak256(L1.raw) });
    // With no act read, the search holds at the block of the transaction whose receipt is out of form, a call that began
    // below it having moved on. The next call begins at that block and ends there, as every later call would: the read
    // held the search there, pending, on every call.
    const alone = ledgerReader({ ...spec, txs: [spec.txs[0]!] });
    const reader = { ...alone, receipt: async (tx: Hex) => (tx === keccak256(L1.raw) ? ({ status: 1, blockNumber: "x", logs: [] } as never) : alone.receipt(tx)) };
    expect(await sessionTempo.status(issuedAt(ref as never, BLOCK - 2n), reader as never, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      search: { block: BLOCK },
      foreign: [],
    });
    expect(await sessionTempo.status(ref as never, reader as never, { ...query, search: { block: BLOCK } } as never)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});
