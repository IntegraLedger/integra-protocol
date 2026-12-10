// The Tempo reads where the transaction the reference names is the act, read by its hash before the search, and the
// search's first page then fails: the act already read is never hidden by a failure after it, so the answer is the act,
// `settled`, which no read left unread changes (read-status rule 19), never `unreadable` by the page's reason. On the
// session, the live Moderato v2 opening, row "L1" of vectors/mpp-session-tempo.json; on the split-memo charge, the
// stock `mppx` 0.22.10 client's transaction signed through the vectors' oracle (eip155-tempo-mpp-split-oracle.ts) with
// Anvil's published development key #0, its receipt's logs those a TIP-20 `transferWithMemo` call emits, written here.
import { readFileSync } from "node:fs";
import { keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm-abi.js";
import { ReaderError, type EvmLog } from "../src/evm.js";
import { TRANSFER_TOPIC } from "../src/internal/evm.js";
import { sessionTempo, type SessionRef } from "../src/mpp.js";
import { tempoSplitMemo, type TempoSplitRef } from "../src/mpp-tempo.js";
import { TRANSFER_WITH_MEMO_TOPIC } from "../src/tempo.js";
import { ledgerReader } from "./eip155-tempo-mpp-ledger.js";
import { tempoLedgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY, H, mppxPays, NOW, viemRead, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";
import { issuedAt } from "./evm-blocks.js";

describe("mpp/session/tempo: the named opening read by its hash, the first page failing", () => {
  const T = JSON.parse(readFileSync(new URL("../vectors/mpp-session-tempo.json", import.meta.url), "utf8"));
  const L1 = T["L1"] as { raw: Hex; sender: Hex; receipt: { status: 0 | 1; blockNumber: string; logs: EvmLog[] } };
  const BLOCK = BigInt(L1.receipt.blockNumber);
  const opened = L1.receipt.logs.find((l) => l.topics[0] === "0xdebaba36f0e9c7978f536fed432d9360b1f9646d7ca88531c34c3eae43f154a7")!;
  const word = (i: number): Hex => `0x${opened.data.slice(2 + 64 * i, 2 + 64 * (i + 1))}`;
  const hash = keccak256(L1.raw);
  const ref = {
    network: "eip155:42431",
    opened: { address: opened.address, version: "v2", channel: opened.topics[1]!, h: word(3), chainId: 42431 },
    payer: L1.sender,
    payee: `0x${opened.topics[3]!.slice(26)}`,
    signed: keccak256("0x00"),
    transaction: hash,
  } as unknown as SessionRef;

  it("settles on it, never unreadable by the page's reason", async () => {
    const base = ledgerReader({
      network: "eip155:42431",
      heads: { latest: BLOCK + 10n, safe: BLOCK + 5n, finalized: BLOCK + 5n },
      txs: [{ hash, block: BLOCK, status: 1, from: L1.sender, to: opened.address, input: "0x", logs: L1.receipt.logs, raw: L1.raw }],
    });
    let pages = 0;
    const reader = {
      ...base,
      logs: async () => {
        pages++;
        throw new ReaderError("transport", "rate limited");
      },
    };
    const answer = await sessionTempo.status(issuedAt(ref as never, BLOCK - 1n), reader as never, { act: "payment", finality: "finalized" });
    expect(pages).toBeGreaterThan(0);
    expect(answer).toMatchObject({ state: "settled", transaction: hash });
  });
});

describe("mpp/charge/tempo/split-memo: the named charge read by its hash, the first page failing", () => {
  const PAYEE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
  const PAYER = privateKeyToAccount(DEV_KEY).address;
  const PAYEE = privateKeyToAccount(PAYEE_KEY).address;
  /** pathUSD, Tempo's TIP-20 at its fixed address. */
  const CURRENCY = "0x20c0000000000000000000000000000000000000" as const;
  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
  const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
  const uint = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;

  /** A pull charge challenge to the payee, as lcp's `advertise` places it. */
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
  /** The logs the stock client's transaction emits on success: the primary with its attribution memo, then H's split. */
  function paidLogs(raw: Hex): EvmLog[] {
    const primary = viemRead(raw).calls[0]!.data;
    const attribution = `0x${primary.slice(2 + 8 + 64 + 64)}` as Hex;
    const logs = (amount: bigint, memo: Hex): EvmLog[] => [
      { address: CURRENCY, topics: [TRANSFER_TOPIC, word(PAYER), word(PAYEE)], data: uint(amount) },
      { address: CURRENCY, topics: [TRANSFER_WITH_MEMO_TOPIC, word(PAYER), word(PAYEE), memo], data: uint(amount) },
    ];
    return [...logs(9999n, attribution), ...logs(1n, H)];
  }

  it("settles on it, never unreadable by the page's reason", async () => {
    const paid = await mppxPays(placed(), "pull", NOW, DEV_KEY);
    const raw = paid.credential.payload["signature"] as Hex;
    const made = await tempoSplitMemo.reference(paid.credential as never, placed() as never);
    if ("refused" in made) throw new Error(`reference refused: ${made.code}`);
    const ref = { ...(made as TempoSplitRef), transaction: keccak256(raw) };
    const base = tempoLedgerReader({
      network: "eip155:42431",
      heads: { latest: 30n, safe: 30n, finalized: 30n },
      txs: [{ hash: keccak256(raw), block: 20n, status: 1, from: PAYER, to: CURRENCY, input: "0x", logs: paidLogs(raw), raw }],
    });
    let pages = 0;
    const reader = {
      ...base,
      logs: async () => {
        pages++;
        throw new ReaderError("transport", "rate limited");
      },
    };
    const answer = await tempoSplitMemo.status(ref, reader as never, { act: "payment", finality: "finalized" });
    expect(pages).toBeGreaterThan(0);
    expect(answer).toMatchObject({ state: "settled", transaction: keccak256(raw), presented: "yes" });
  });
});
