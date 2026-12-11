// The position an EVM read's search answers, on an endpoint whose calls are answered by backends at different heads:
// the logs by one that holds a block, the receipt by one behind it. A transaction the search met and the read could not
// read is not searched: the position answered is not past it, so the call that resumes from the position meets it again.
import { describe, expect, it } from "vitest";
import { addressWord, hexOf, keccakHex, uintWord, type Hex } from "../src/evm-abi.js";
import { AUTHORIZATION_USED_TOPIC, TRANSFER_TOPIC, type EvmCursor } from "../src/evm.js";
import { evmAuthorization } from "../src/mpp.js";
import { ledgerReader, type LedgerSpec } from "./eip155-tempo-mpp-ledger.js";

const PAYER = "0x70997970c51812dc3a010c7e01a8b17eb6aebd40" as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const TOKEN = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const NONCE = keccakHex("nonce");
const topic = (a: Hex): Hex => hexOf(addressWord(a));
const word = (v: bigint): Hex => hexOf(uintWord(v));

describe("the search position of an EVM read behind backends at different heads", () => {
  const ref = {
    network: "eip155:84532" as const,
    payee: PAYEE,
    payer: PAYER,
    authorization: { at: TOKEN, nonce: NONCE, deadline: "999999999999" },
    presented: { token: TOKEN, from: PAYER, to: PAYEE, value: "5", nonce: NONCE },
  };
  const tx = `0x${"12".repeat(32)}` as Hex;
  const logs = [
    { address: TOKEN, topics: [AUTHORIZATION_USED_TOPIC, topic(PAYER), NONCE], data: "0x" as Hex },
    { address: TOKEN, topics: [TRANSFER_TOPIC, topic(PAYER), topic(PAYEE)], data: word(5n) },
  ];
  // The use of the nonce is in block 5. The endpoint answers one block of logs a call, so the search reads blocks 0 to 7
  // in its eight pages and stops at 8, short of the head.
  const spec: LedgerSpec = {
    network: "eip155:84532",
    heads: { latest: 20n, safe: 20n, finalized: 20n },
    txs: [{ hash: tx, block: 5n, status: 1, from: PAYEE, to: TOKEN, input: "0x", logs }],
    logRange: 1n,
    // The nonce reads unused: the backend that answers the state is behind the use too.
    call: () => word(0n),
  };
  const query = { act: "payment", finality: "finalized" } as const;

  it("is not past a transaction the search met whose receipt the endpoint did not show", async () => {
    const base = ledgerReader(spec);
    const receipts: Hex[] = [];
    // The receipt is asked of a backend that does not hold block 5 yet.
    const behind = { ...base, receipt: async (h: Hex) => (receipts.push(h), null) };
    const first = await evmAuthorization.status(ref, behind, query);
    expect(receipts).toEqual([tx]);
    expect(first).toMatchObject({ state: "pending" });
    const position = (first as { search?: EvmCursor }).search;
    expect(position, JSON.stringify(first, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toBeDefined();
    expect(position!.block <= 5n, `the position answered is ${position?.block}, the transaction met and not read is in block 5`).toBe(true);
    // The next call, from that position, on backends that hold the block and the state: it meets the transaction
    // again, and the payment is settled by it.
    const caughtUp = ledgerReader({ ...spec, call: () => word(1n) });
    expect(await evmAuthorization.status(ref, caughtUp, { ...query, search: position! })).toMatchObject({ state: "settled", transaction: tx });
  });

  it("names a transaction the search met above the final mark, which the position carries: the position is the search's own", async () => {
    // Block 5 is above the finalized block, 3: the act is named, and is not yet the answer. The position resumes from the
    // block after the final head, which the next call reads again, and carries the act at the block it was seen in.
    const above: LedgerSpec = { ...spec, heads: { latest: 20n, safe: 3n, finalized: 3n }, call: (_to, _data, block) => word(block >= 5n ? 1n : 0n) };
    const first = await evmAuthorization.status(ref, ledgerReader(above), query);
    expect(first).toMatchObject({ state: "pending", reason: "below-mark", transaction: tx, search: { block: 4n, acts: [{ transaction: tx, block: 5n }] } });
    // The next call reads the act the position carries before anything else.
    const final = ledgerReader({ ...spec, call: () => word(1n) });
    expect(await evmAuthorization.status(ref, final, { ...query, search: (first as { search: EvmCursor }).search })).toMatchObject({ state: "settled", transaction: tx });
  });

  it("is not past the transaction it could not read where it also met one it could not decode above it", async () => {
    // In block 7, a use of the nonce on another contract, by a call the read cannot decode: it holds the search at 7.
    const OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Hex;
    const tx7 = `0x${"34".repeat(32)}` as Hex;
    const both: LedgerSpec = {
      ...spec,
      txs: [...spec.txs, { hash: tx7, block: 7n, status: 1, from: PAYEE, to: OTHER, input: "0x", logs: [{ address: OTHER, topics: [AUTHORIZATION_USED_TOPIC, topic(PAYER), NONCE], data: "0x" as Hex }] }],
    };
    const base = ledgerReader(both);
    const behind = { ...base, receipt: async (h: Hex) => (h === tx ? null : base.receipt(h)) };
    const first = await evmAuthorization.status(ref, behind, query);
    const position = (first as { search?: EvmCursor }).search;
    expect(first).toMatchObject({ state: "pending" });
    expect(position !== undefined && position.block <= 5n, `the position answered is ${position?.block}, the transaction met and not read is in block 5`).toBe(true);
  });

  it("control: reads on from where it stopped where every transaction it met was read", async () => {
    const none: LedgerSpec = { ...spec, txs: [] };
    expect(await evmAuthorization.status(ref, ledgerReader(none), query)).toMatchObject({ state: "pending", search: { block: 8n } });
  });

  it("control: counts no page the endpoint refused as searched, and keeps the pages it read", async () => {
    // A backend behind refuses every page that ends past its head, block 3, at every width.
    const base = ledgerReader({ ...spec, logRange: 10_000n });
    const asked: [bigint, bigint][] = [];
    const lagging = {
      ...base,
      logs: async (f: Parameters<typeof base.logs>[0]) => {
        asked.push([f.fromBlock, f.toBlock]);
        if (f.toBlock > 3n) throw new (await import("../src/evm.js")).ReaderError("too-large", "block range extends beyond current head block");
        return base.logs(f);
      },
    };
    const answer = await evmAuthorization.status(ref, lagging, query);
    // The page of block 4 alone is refused: nothing past block 3 was searched, so the search is held at block 4, where
    // the next call resumes, and the pages through block 3 stand.
    expect(asked.at(-1)).toEqual([4n, 4n]);
    expect(answer).toMatchObject({ state: "pending", search: { block: 4n } });
  });
});
